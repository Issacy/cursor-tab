import type * as vs from 'vscode';
import type { Edit } from './transport';
import type { CancelCause, Trace } from './logging';

type Request = {
    editor: vs.TextEditor;
    version: number;
    anchor: number;
    controller: AbortController;
    done: boolean;
    queue: Edit[];
    trace?: Trace;
};

type Typing = {
    inserted: string;
    changes: number;
    lastStart: number;
    lastEnd: number;
};

// Track only input since each request. The existing planner owns its source snapshot.
export class SuggestionCache<T extends Request> {
    private readonly entries = new Map<T, Typing>();

    get empty() { return this.entries.size === 0; }
    has(batch: T) { return this.entries.has(batch); }
    forget(batch: T) { return this.entries.delete(batch); }

    private drop(batch: T, reason: CancelCause) {
        this.entries.delete(batch);
        batch.controller.abort(reason);
    }

    clear(reason: CancelCause) {
        for (const batch of this.entries.keys()) this.drop(batch, reason);
    }

    close(document: vs.TextDocument) {
        for (const batch of this.entries.keys()) {
            if (batch.editor.document === document) this.drop(batch, 'editor-changed');
        }
    }

    track(editor: vs.TextEditor, change: vs.TextDocumentContentChangeEvent, batch?: T) {
        const { text, rangeOffset: start, rangeLength } = change;
        if (rangeLength || !text || /[\r\n]/.test(text)) {
            this.clear('document-changed');
            return;
        }
        if (batch && batch.editor === editor && batch.anchor === start) {
            this.entries.set(batch, { inserted: '', changes: 0, lastStart: start, lastEnd: start });
        }
        for (const [owner, input] of this.entries) {
            const index = start - owner.anchor;
            if (owner.editor !== editor || owner.version + input.changes + 1 !== editor.document.version ||
                input.changes >= 6 || index < 0 || index > input.inserted.length) {
                this.drop(owner, 'document-changed');
                continue;
            }
            input.inserted = input.inserted.slice(0, index) + text + input.inserted.slice(index);
            input.changes++;
            input.lastStart = start;
            input.lastEnd = start + text.length;
            if (owner === batch) owner.trace?.event('cache-track', 1);
        }
        if (this.entries.size > 5) this.drop(this.entries.keys().next().value!, 'superseded');
    }

    take(editor: vs.TextEditor) {
        const doc = editor.document;
        const caret = doc.offsetAt(editor.selection.active);
        for (const [batch, input] of this.entries) {
            if (!batch.done) continue;
            if (batch.editor !== editor || doc.version !== batch.version + input.changes) {
                this.drop(batch, 'document-changed');
                continue;
            }
            // VS Code can emit the document event before moving the caret into a pair.
            if (caret <= input.lastStart || caret > input.lastEnd) continue;
            this.entries.delete(batch);
            const edit = batch.queue[0];
            const left = input.inserted.slice(0, caret - batch.anchor);
            const right = input.inserted.slice(left.length);
            if (!edit || edit.start !== batch.anchor || !edit.text.startsWith(left) ||
                !edit.text.endsWith(right) || (right.length && edit.end !== edit.start) ||
                edit.text.length <= input.inserted.length) {
                batch.trace?.event('cache-miss', 1);
                continue;
            }
            // Applying this residual must reconstruct the original predicted document.
            // Later offsets were already computed against that document.
            const text = edit.text.slice(left.length, edit.text.length - right.length);
            batch.queue[0] = { start: caret, end: caret + (edit.end - edit.start), text };
            batch.version = doc.version;
            batch.anchor = caret;
            batch.trace?.event('cache-hit', 1);
            return { batch, prefix: left };
        }
    }
}
