import type { DecodeIssue, Trace } from './logging';
import { connect, constants } from 'node:http2';
import { Predictions } from '../../core/build/dist/js/productionLibrary/cursor-tab-core.js';

type Candidate = { text: string; first?: number; last?: number; missingText?: boolean };
export type Edit = { start: number; end: number; text: string };
export type Snapshot = { path: string; language: string; text: string; line: number; column: number; offset: number };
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

type PlanOptions = { editor?: boolean; trace?: Trace };

export function planEdits(source: string, candidates: Candidate[], offset: number,
    { editor, trace }: PlanOptions = {}): Edit[] {
    const plan = new Predictions(source);
    trace?.rangesForPlan(plan.lineCount, candidates);
    for (const [index, item] of candidates.entries()) {
        const { first, last } = item;
        if (first === undefined && last === undefined && candidates.length === 1) {
            const eol = source.includes('\r\n') ? '\r\n' : '\n';
            return item.text ? [{ start: offset, end: offset, text: item.text.replace(/\r?\n/g, eol) }] : [];
        }
        // Bound both values before crossing the Kotlin Int boundary.
        if (first === undefined || last === undefined || !Number.isSafeInteger(first) ||
            !Number.isSafeInteger(last) || Math.abs(first) > 0x7fffffff || Math.abs(last) > 0x7fffffff) {
            trace?.rejected(index, 'invalid-range', false);
            throw new InvalidResponse('plan');
        }
        const issue = item.missingText ? 'missing-text' : plan.tryReplace(first, last, item.text);
        if (issue) {
            // Discard the failed candidate and its entire suffix. Never guess a replacement.
            const keep = !!editor && ['overlap', 'out-of-bounds', 'missing-text'].includes(issue) &&
                safePrefix(source, offset, plan.edits());
            trace?.rejected(index, issue, keep);
            if (!keep) throw new InvalidResponse('plan');
            break;
        }
    }
    return plan.edits().map(({ start, end, text }) => ({ start, end, text }));
}

export async function decode(chunks: AsyncIterable<Buffer> | Iterable<Buffer>, trace?: Trace, editor = false): Promise<Candidate[]> {
    const edits: Candidate[] = [];
    let current: Candidate | undefined;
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
        }
        current = undefined;
        hasText = inEdit = removeEol = false;
    }
    for await (const chunk of chunks) {
        if (trace) trace.stage = 'decode';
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
            }
        }
        if (trace) trace.stage = 'stream';
    }
    if (trace) trace.stage = 'decode';
    if (pending.length) reject('truncated-frame');
    if (inEdit) reject('unclosed-edit');
    if (!finished) reject('missing-end');
    commit();
    return edits;
}

export async function predict(doc: Snapshot, token: string, signal: AbortSignal, trace?: Trace, editor = false): Promise<Edit[]> {
    signal.throwIfAborted();
    trace?.snapshot(doc.line, doc.column, doc.text);
    const data = Buffer.from(JSON.stringify({
        currentFile: {
            relativeWorkspacePath: doc.path, contents: doc.text, languageId: doc.language,
            cursorPosition: { line: doc.line, column: doc.column }
        },
        modelName: '', diffHistory: [], supportsCpt: true, supportsCrlfCpt: true
    }));
    const head = Buffer.alloc(5);
    head.writeUInt32BE(data.length, 1);
    if (trace) trace.stage = 'request';
    const client = connect('https://api2.cursor.sh');
    const stop = () => client.destroy();
    client.on('error', stop);
    signal.addEventListener('abort', stop, { once: true });
    try {
        const stream = client.request({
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
        const edits = await decode(stream, trace, editor);
        signal.throwIfAborted();
        if (trace) {
            trace.stage = 'plan';
            trace.candidates = edits.length;
            trace.emptyText = edits.every(item => !item.text);
        }
        const result = planEdits(doc.text, edits, doc.offset, { editor, trace });
        trace?.planned(result);
        if (trace) {
            trace.edits = result.length;
            trace.stage = 'present';
        }
        return result;
    } finally {
        signal.removeEventListener('abort', stop);
        client.destroy();
    }
}
