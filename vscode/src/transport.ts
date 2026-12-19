import type { DecodeIssue, Trace } from './logging';
import type { RequestContext } from './context';
import type { Connections } from './connections';
import { constants } from 'node:http2';
import { Predictions } from '../../core/build/dist/js/productionLibrary/cursor-tab-core.js';

export type CursorTarget = { relativePath: string; lineNumberOneIndexed: number; shouldRetriggerCpp: boolean };
type Candidate = { text: string; first?: number; last?: number; missingText?: boolean };
export type Edit = { start: number; end: number; text: string };
export type Snapshot = { path: string; language: string; text: string; line: number; column: number; offset: number; context?: RequestContext; limits?: { threshold: number; radius: number }; intent?: 'cursor_prediction' | 'lint_errors' };
export class TabDenied extends Error {}

const maxBytes = 1024 * 1024;
export class InvalidResponse extends Error {
    constructor(readonly stage: 'decode' | 'plan') { super('Invalid Tab response'); }
}
export class HttpFailure extends Error {
    constructor(readonly status: number) { super('Tab request failed'); }
}

// Offsets refer to the document after each preceding insertion.
function safePrefix(source: string, offset: number, edits: Edit[]) {
    const eol = source.includes('\r\n') ? '\r\n' : '\n';
    let inserted = 0;
    for (const edit of edits) {
        if (edit.start !== edit.end || !edit.text.trim()) return false;
        const original = edit.start - inserted;
        if (original !== offset) {
            if (!inserted || original !== offset + eol.length || !source.startsWith(eol, offset)) return false;
            offset = original;
        }
        inserted += edit.text.length;
    }
    return edits.length > 0;
}

type Preview = { append(edit: Edit): void; retract(): void; target?(value: CursorTarget): void };
type PlanOptions = { editor?: boolean; trace?: Trace };

function planner(source: string, offset: number, { editor, trace }: PlanOptions, preview?: Preview) {
    const plan = new Predictions(source);
    let index = 0, delivered = 0;
    let issue: string | undefined;
    let hold = false;

    function canKeep(reason: string, edits: Edit[]) {
        return !!editor && ['overlap', 'out-of-bounds', 'missing-text'].includes(reason) &&
            safePrefix(source, offset, edits);
    }

    // Only advance on complete ranges. The source coordinates never change after acceptance.
    function advance(items: Candidate[], final = false) {
        if (issue) return;
        for (; index < items.length; index++) {
            const { first, last, text, missingText } = items[index];
            if (first === undefined || last === undefined || !Number.isSafeInteger(first) ||
                !Number.isSafeInteger(last) || Math.abs(first) > 0x7fffffff || Math.abs(last) > 0x7fffffff) {
                issue = 'invalid-range';
                break;
            }
            issue = missingText ? 'missing-text' : plan.tryReplace(first, last, text) ?? undefined;
            if (issue) break;
            if (final || hold || !preview) continue;
            const edits = plan.edits();
            if (edits.length === delivered) continue;
            const edit = edits[delivered];
            // Hold deletions and all edits that depend on them until the stream is validated.
            if (!edit.text.trim()) { hold = true; continue; }
            preview.append({ start: edit.start, end: edit.end, text: edit.text });
            delivered++;
        }
        // Invalidate an unsafe preview immediately, even if the server delays the trailer.
        if (!final && issue && delivered && !canKeep(issue, plan.edits())) preview?.retract();
    }

    function finish(items: Candidate[]): Edit[] {
        trace?.rangesForPlan(plan.lineCount, items);
        if (items.length === 1 && items[0].first === undefined && items[0].last === undefined) {
            const eol = source.includes('\r\n') ? '\r\n' : '\n';
            const text = items[0].text.replace(/\r?\n/g, eol);
            return text ? [{ start: offset, end: offset, text }] : [];
        }
        advance(items, true);
        const edits = plan.edits().map(({ start, end, text }) => ({ start, end, text }));
        if (issue) {
            const keep = canKeep(issue, edits);
            trace?.rejected(index, issue, keep);
            if (!keep) throw new InvalidResponse('plan');
        }
        return edits;
    }
    return { advance, finish, requestText(line: number, limits: Snapshot['limits']) {
        return plan.requestText(line, limits?.threshold ?? 50_000, limits?.radius ?? 300);
    } };
}

export function planEdits(source: string, candidates: Candidate[], offset: number, options: PlanOptions = {}): Edit[] {
    return planner(source, offset, options).finish(candidates);
}

export async function decode(chunks: AsyncIterable<Buffer> | Iterable<Buffer>, trace?: Trace, editor = false,
    onDone?: (items: Candidate[]) => void, onTarget?: (target: CursorTarget) => void): Promise<Candidate[]> {
    const edits: Candidate[] = [];
    let current: Candidate | undefined;
    let target: CursorTarget | undefined;
    const decoder = new TextDecoder('utf-8', { fatal: true });
    let hasText = false, inEdit = false, finished = false, removeEol = false;
    let pending: Buffer = Buffer.alloc(0), total = 0;
    function reject(reason: DecodeIssue): never {
        trace?.decodeError(reason);
        throw new InvalidResponse('decode');
    }
    function commit(done = false) {
        if (current) {
            if (!hasText) {
                // An omitted payload must never become a deletion.
                if (!editor || !done || !edits.length || current.first === undefined) reject('missing-text');
                current.missingText = true;
            }
            if (removeEol) current.text = current.text.replace(/^\r?\n/, '');
            if (edits.length >= 64) reject('candidate-limit');
            edits.push(current);
            if (hasText) trace?.completedEdit();
            if (done) onDone?.(edits);
        }
        current = undefined;
        hasText = inEdit = removeEol = false;
    }
    for await (const chunk of chunks) {
        if (trace) trace.stage = 'decode';
        if (chunk.length) trace?.receivedData();
        total += chunk.length;
        if (trace) trace.bytes = total;
        if (total > maxBytes) reject('size-limit');
        pending = Buffer.concat([pending, chunk]);
        while (pending.length >= 5) {
            const size = pending.readUInt32BE(1);
            if (size > maxBytes || finished) reject(finished ? 'after-end' : 'size-limit');
            if (pending.length < 5 + size) break;
            const flag = pending[0];
            if (flag !== 0 && flag !== 2) reject('frame-flag');
            let msg;
            try {
                msg = JSON.parse(decoder.decode(pending.subarray(5, size + 5)));
            } catch {
                reject('invalid-json');
            }
            if (!msg || typeof msg !== 'object' || Array.isArray(msg)) reject('frame-shape');
            for (const key of ['beginEdit', 'doneEdit', 'shouldRemoveLeadingEol']) {
                if (key in msg && typeof msg[key] !== 'boolean') reject('flag-type');
            }
            pending = pending.subarray(size + 5);
            if (msg.error) {
                if (['unauthenticated','permission_denied'].includes(msg.error.code)) throw new TabDenied();
                reject('server-error');
            }
            if (flag === 2) { finished = true; continue; }
            trace?.frame(msg);
            const point = msg.cursorPredictionTarget;
            if (editor && !target && typeof point?.relativePath === 'string' && point.relativePath &&
                Number.isSafeInteger(point.lineNumberOneIndexed) && point.lineNumberOneIndexed >= 1) {
                target = { relativePath: point.relativePath, lineNumberOneIndexed: point.lineNumberOneIndexed,
                    shouldRetriggerCpp: point.shouldRetriggerCpp === true };
            }
            if (msg.beginEdit) {
                if (current || inEdit) reject('nested-edit');
                inEdit = true;
            }
            if ('rangeToReplace' in msg) {
                if (!msg.rangeToReplace) reject('missing-range');
                current ??= { text: '' };
                if (current.first !== undefined) reject('duplicate-range');
                const range = msg.rangeToReplace;
                if (!Number.isSafeInteger(range.startLineNumber) || !Number.isSafeInteger(range.endLineNumberInclusive)) reject('range-type');
                current.first = range.startLineNumber;
                current.last = range.endLineNumberInclusive;
                removeEol = !!msg.shouldRemoveLeadingEol;
            }
            if (msg.text !== undefined) {
                if (typeof msg.text !== 'string') reject('text-type');
                current ??= { text: '' };
                hasText = true;
                current.text += msg.text;
            }
            if (msg.doneEdit) {
                if (!current) reject('missing-text');
                commit(true);
            }
        }
        if (trace) trace.stage = 'stream';
    }
    if (trace) trace.stage = 'decode';
    if (pending.length) reject('truncated-frame');
    if (inEdit) reject('unclosed-edit');
    if (!finished) reject('missing-end');
    commit();
    if (target) onTarget?.(target);
    return edits;
}

export async function predict(connections: Connections, doc: Snapshot, token: string, signal: AbortSignal,
    trace?: Trace, preview?: Preview): Promise<Edit[]> {
    signal.throwIfAborted();
    const editor = !!preview;
    const plan = planner(doc.text, doc.offset, { editor, trace }, preview);
    const contents = editor ? plan.requestText(doc.line, doc.limits) : doc.text;
    trace?.snapshot(doc.line, doc.column, doc.text, contents.length);
    if (editor && doc.context) {
        const { fileDiffHistories, linterErrors, additionalFiles } = doc.context;
        trace?.context(fileDiffHistories.reduce((n, group) => n + group.diffHistory.length, 0),
            linterErrors?.errors.length ?? 0, additionalFiles.length);
    }
    const data = Buffer.from(JSON.stringify({
        ...(editor ? doc.context : undefined),
        cppIntentInfo: editor && doc.intent ? { source: doc.intent } : undefined,
        currentFile: {
            relativeWorkspacePath: doc.path, contents, languageId: doc.language,
            cursorPosition: { line: doc.line, column: doc.column }
        },
        modelName: '', diffHistory: [], supportsCpt: true, supportsCrlfCpt: true
    }));
    const head = Buffer.alloc(5);
    head.writeUInt32BE(data.length, 1);
    if (trace) trace.stage = 'request';
    const connecting = trace && performance.now();
    const lease = connections.acquire(token);
    const connected = trace && !lease.reused ? () => { trace.connectMs = Math.round(performance.now() - connecting!); } : undefined;
    if (connected) lease.client.once('connect', connected);
    if (trace) trace.connection = lease.reused ? 'reused' : 'new';
    try {
        const stream = lease.client.request({
            ':method': 'POST', ':path': '/aiserver.v1.AiService/StreamCpp',
            'content-type': 'application/connect+json', 'connect-protocol-version': '1',
            'authorization': 'Bearer ' + token
        }, { signal });
        stream.on('response', headers => {
            const status = Number(headers[constants.HTTP2_HEADER_STATUS]);
            trace?.response(status);
            if (status !== 200) stream.destroy(status === 401 || status === 403 ? new TabDenied() : new HttpFailure(status));
        });
        stream.end(Buffer.concat([head, data]));
        if (trace) trace.stage = 'stream';
        const edits = await decode(stream, trace, editor, items => {
            signal.throwIfAborted();
            if (editor) plan.advance(items);
        }, preview?.target);
        signal.throwIfAborted();
        if (trace) {
            trace.stage = 'plan';
            trace.candidates = edits.length;
            trace.emptyText = edits.every(item => !item.text);
        }
        const result = plan.finish(edits);
        trace?.planned(result);
        if (trace) {
            trace.edits = result.length;
            trace.stage = 'present';
        }
        return result;
    } finally {
        if (connected) lease.client.off('connect', connected);
        lease.release();
    }
}
