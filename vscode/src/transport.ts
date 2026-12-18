import type { Trace } from './logging';
import { connect, constants } from 'node:http2';
import { Predictions } from '../../core/build/dist/js/productionLibrary/cursor-tab-core.js';

type Candidate = { text: string; first?: number; last?: number };
export type Edit = { start: number; end: number; text: string };
export type Snapshot = { path: string; language: string; text: string; line: number; column: number; offset: number };
export class TabDenied extends Error {}

const maxBytes = 1024 * 1024;
const invalid = () => new Error('Invalid Tab response');

export function planEdits(source: string, candidates: Candidate[], offset: number): Edit[] {
    const plan = new Predictions(source);
    for (const item of candidates) {
        if (item.first === undefined && item.last === undefined && candidates.length === 1) {
            const eol = source.includes('\r\n') ? '\r\n' : '\n';
            return item.text ? [{ start: offset, end: offset, text: item.text.replace(/\r?\n/g, eol) }] : [];
        }
        if (!Number.isSafeInteger(item.first) || !Number.isSafeInteger(item.last)
            || item.first! < 1 || item.last! < item.first! || item.last! > source.length + 1) throw invalid();
        plan.replace(item.first!, item.last!, item.text);
    }
    return plan.edits().map(({ start, end, text }) => ({ start, end, text }));
}

export async function decode(chunks: AsyncIterable<Buffer> | Iterable<Buffer>, trace?: Trace): Promise<Candidate[]> {
    const edits: Candidate[] = [];
    let current: Candidate | undefined;
    const decoder = new TextDecoder('utf-8', { fatal: true });
    let hasText = false, inEdit = false, finished = false, removeEol = false;
    let pending: Buffer = Buffer.alloc(0), total = 0;
    function commit() {
        if (current) {
            if (!hasText) throw invalid();
            if (removeEol) current.text = current.text.replace(/^\r?\n/, '');
            if (edits.length >= 64) throw invalid();
            edits.push(current);
        }
        current = undefined;
        hasText = inEdit = removeEol = false;
    }
    for await (const chunk of chunks) {
        if (trace) trace.stage = 'decode';
        total += chunk.length;
        if (total > maxBytes) throw invalid();
        pending = Buffer.concat([pending, chunk]);
        while (pending.length >= 5) {
            const size = pending.readUInt32BE(1);
            if (size > maxBytes || finished) throw invalid();
            if (pending.length < 5 + size) break;
            const flag = pending[0];
            if (flag !== 0 && flag !== 2) throw invalid();
            const msg = JSON.parse(decoder.decode(pending.subarray(5, size + 5)));
            if (!msg || typeof msg !== 'object' || Array.isArray(msg)) throw invalid();
            for (const key of ['beginEdit', 'doneEdit', 'shouldRemoveLeadingEol']) {
                if (key in msg && typeof msg[key] !== 'boolean') throw invalid();
            }
            pending = pending.subarray(size + 5);
            if (msg.error) {
                if (['unauthenticated','permission_denied'].includes(msg.error.code)) throw new TabDenied();
                throw invalid();
            }
            if (flag === 2) { finished = true; continue; }
            trace?.frame(msg);
            if (msg.beginEdit) {
                if (current || inEdit) throw invalid();
                inEdit = true;
            }
            if ('rangeToReplace' in msg) {
                if (!msg.rangeToReplace) throw invalid();
                current ??= { text: '' };
                if (current.first !== undefined) throw invalid();
                const range = msg.rangeToReplace;
                if (!Number.isSafeInteger(range.startLineNumber) || !Number.isSafeInteger(range.endLineNumberInclusive)) throw invalid();
                current.first = range.startLineNumber;
                current.last = range.endLineNumberInclusive;
                removeEol = !!msg.shouldRemoveLeadingEol;
            }
            if (msg.text !== undefined) {
                if (typeof msg.text !== 'string') throw invalid();
                current ??= { text: '' };
                hasText = true;
                current.text += msg.text;
            }
            if (msg.doneEdit) commit();
        }
        if (trace) trace.stage = 'stream';
    }
    if (trace) trace.stage = 'decode';
    if (pending.length || inEdit || !finished) throw invalid();
    commit();
    return edits;
}

export async function predict(doc: Snapshot, token: string, signal: AbortSignal, trace?: Trace): Promise<Edit[]> {
    signal.throwIfAborted();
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
            if (trace) trace.status = status;
            if (status !== 200) stream.destroy(status === 401 || status === 403 ? new TabDenied() : invalid());
        });
        stream.end(Buffer.concat([head, data]));
        if (trace) trace.stage = 'stream';
        const edits = await decode(stream, trace);
        signal.throwIfAborted();
        if (trace) {
            trace.stage = 'plan';
            trace.candidates = edits.length;
            trace.emptyText = edits.every(item => !item.text);
        }
        const result = planEdits(doc.text, edits, doc.offset);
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
