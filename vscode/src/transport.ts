import type { DecodeIssue, Trace } from './logging';
import type { EditorRequest } from './context';
import type { Connections } from './connections';
import { constants } from 'node:http2';
import { Predictions } from '../../core/build/dist/js/productionLibrary/cursor-tab-core.js';

export type CursorTarget = { relativePath: string; lineNumberOneIndexed: number; shouldRetriggerCpp: boolean };
type Candidate = { text: string; first?: number; last?: number; missingText?: boolean };
export type Edit = { start: number; end: number; text: string };
export type Snapshot = { path: string; language: string; text: string; line: number; column: number; offset: number; prepared?: EditorRequest; intent?: 'cursor_prediction' | 'lint_errors' };
export class TabDenied extends Error {}

const maxBytes = 1024 * 1024;
export class InvalidResponse extends Error {
    constructor(readonly stage: 'decode' | 'plan') { super('Invalid Tab response'); }
}
export class HttpFailure extends Error {
    constructor(readonly status: number) { super('Tab request failed'); }
}

type Preview = { append(edit: Edit): void; retract(): void; target?(value: CursorTarget, after: number): void };
type PlanOptions = { editor?: boolean; trace?: Trace };

function rangeIssue({ first, last, missingText }: Candidate) {
    if (first === undefined || last === undefined || !Number.isSafeInteger(first) ||
        !Number.isSafeInteger(last) || Math.abs(first) > 0x7fffffff || Math.abs(last) > 0x7fffffff) return 'invalid-range';
    if (missingText) return 'missing-text';
}

function recoverable(reason: string) {
    return ['overlap', 'out-of-bounds', 'missing-text'].includes(reason);
}

function rawInsertion(items: Candidate[], offset: number, eol: string) {
    if (items.length === 1 && items[0].first === undefined && items[0].last === undefined) {
        const text = items[0].text.replace(/\r?\n/g, eol);
        return text ? [{ start: offset, end: offset, text }] : [];
    }
}

export function planEdits(source: string, items: Candidate[], offset: number, { editor, trace }: PlanOptions = {}): Edit[] {
    const plan = new Predictions(source);
    trace?.rangesForPlan(plan.lineCount, items);
    const raw = rawInsertion(items, offset, source.includes('\r\n') ? '\r\n' : '\n');
    if (raw) return raw;
    for (const [index, item] of items.entries()) {
        const issue = rangeIssue(item) ?? plan.tryReplace(item.first!, item.last!, item.text);
        if (issue) {
            const keep = !!editor && recoverable(issue) && plan.safePrefix(offset);
            trace?.rejected(index, issue, keep);
            if (!keep) throw new InvalidResponse('plan');
            break;
        }
    }
    return plan.edits().map(({ start, end, text }) => ({ start, end, text }));
}

function planTerminalEdits(source: string, items: Candidate[], offset: number, trace?: Trace): Edit[] {
    if (items.length <= 1) return planEdits(source, items, offset, { trace });
    // Only line 1 contains the command. Plan it against the original input so
    // discarded edits cannot shift the caret or change the replacement range.
    trace?.rangesForPlan(1, items);
    return items.flatMap(item => {
        const implicitCaret = item.first === undefined && item.last === undefined;
        if (!implicitCaret && (item.first !== 1 || item.last !== 1)) return [];
        return planEdits(source, [item], offset);
    });
}

function streamPlan(plan: EditorRequest, offset: number, signal: AbortSignal, preview: Preview, trace?: Trace) {
    const edits: Edit[] = [];
    const editCounts = [0];
    let index = 0, hold = false;
    let rejected: { issue: string; keep: boolean } | undefined;

    async function advance(items: Candidate[], final = false) {
        for (; !rejected && index < items.length; index++) {
            signal.throwIfAborted();
            const item = items[index];
            const invalid = rangeIssue(item);
            const { edit, issue } = invalid ? { issue: invalid, edit: undefined }
                : await plan.replace(item.first!, item.last!, item.text);
            signal.throwIfAborted();
            if (issue) {
                const keep = recoverable(issue) && await plan.safePrefix(offset);
                rejected = { issue, keep };
                if (!final && !keep && edits.length) preview.retract();
                return;
            }
            // Unchanged ranges do not consume a Tab.
            editCounts.push(edits.length + (edit ? 1 : 0));
            if (!edit) continue;
            edits.push(edit);
            // Hold deletions and dependent edits until the stream is validated.
            if (!edit.text.trim()) hold = true;
            if (!final && !hold) preview.append(edit);
        }
    }

    async function finish(items: Candidate[]) {
        trace?.rangesForPlan(plan.source.lineCount, items);
        const raw = rawInsertion(items, offset, plan.source.eol);
        if (raw) {
            editCounts[1] = raw.length;
            return raw;
        }
        await advance(items, true);
        if (rejected) {
            trace?.rejected(index, rejected.issue, rejected.keep);
            if (!rejected.keep) throw new InvalidResponse('plan');
        }
        return edits;
    }
    return { advance, finish, editCounts };
}

export async function decode(chunks: AsyncIterable<Buffer> | Iterable<Buffer>, trace?: Trace, editor = false,
    onDone?: (items: Candidate[]) => void | Promise<void>, onTarget?: (target: CursorTarget, after: number) => void,
    afterJump = false): Promise<Candidate[]> {
    const edits: Candidate[] = [];
    let current: Candidate | undefined;
    let targets: Map<number, CursorTarget> | undefined;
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
                // Later edits must not be previewed ahead of a pending jump.
                if (onDone && !targets) await onDone(edits);
            }
            const point = msg.cursorPredictionTarget;
            if (!editor || !point) continue;
            const after = edits.length + (current || inEdit ? 1 : 0);
            // A leading jump on a follow-up must not hold back a streaming edit.
            if ((afterJump && after === 0) || targets?.has(after)) continue;
            if (typeof point.relativePath === 'string' && point.relativePath &&
                Number.isSafeInteger(point.lineNumberOneIndexed) && point.lineNumberOneIndexed >= 1) {
                targets ??= new Map();
                targets.set(after, { relativePath: point.relativePath, lineNumberOneIndexed: point.lineNumberOneIndexed,
                    shouldRetriggerCpp: point.shouldRetriggerCpp === true });
            }
        }
        if (trace) trace.stage = 'stream';
    }
    if (trace) trace.stage = 'decode';
    if (pending.length) reject('truncated-frame');
    if (inEdit) reject('unclosed-edit');
    if (!finished) reject('missing-end');
    commit();
    if (targets && onTarget) {
        for (const [after, target] of targets) onTarget(target, after);
    }
    return edits;
}

export async function predict(connections: Connections, doc: Snapshot, token: string, signal: AbortSignal,
    trace?: Trace, preview?: Preview): Promise<Edit[]> {
    signal.throwIfAborted();
    const { text: contents, prepared } = doc;
    const plan = prepared && preview ? streamPlan(prepared, doc.offset, signal, preview, trace) : undefined;
    const editor = !!plan;
    trace?.snapshot(doc.line, doc.column, prepared?.source.length ?? contents.length,
        prepared?.source.eol ?? (contents.includes('\r\n') ? '\r\n' : '\n'), contents.length);
    if (prepared) {
        const { fileDiffHistories, linterErrors, additionalFiles } = prepared.context;
        trace?.context(fileDiffHistories.reduce((n, group) => n + group.diffHistory.length, 0),
            linterErrors?.errors.length ?? 0, additionalFiles.length);
    }
    const data = Buffer.from(JSON.stringify({
        ...prepared?.context,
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
        const afterJump = doc.intent === 'cursor_prediction';
        let targets: { value: CursorTarget; after: number }[] | undefined;
        const edits = await decode(stream, trace, editor, plan?.advance, (value, after) => {
            (targets ??= []).push({ value, after });
        }, afterJump);
        signal.throwIfAborted();
        if (trace) {
            trace.stage = 'plan';
            trace.candidates = edits.length;
            trace.emptyText = edits.every(item => !item.text);
        }
        const result = plan ? await plan.finish(edits) : planTerminalEdits(contents, edits, doc.offset, trace);
        signal.throwIfAborted();
        if (targets && plan) {
            // Only a real edit can separate two jumps. Unchanged ranges do not count.
            let lastJump = afterJump ? 0 : -1;
            for (const { value, after } of targets) {
                const count = plan.editCounts[after];
                if (count === undefined || count <= lastJump) continue;
                preview?.target?.(value, count);
                lastJump = count;
            }
        }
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
