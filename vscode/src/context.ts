import * as vs from 'vscode';
import { join } from 'node:path';
import { fileLimits } from './limits';
import type { Edit } from './transport';
import { WorkerEngine } from '../../core/build/dist/js/productionLibrary/cursor-tab-core.js';

type Prepared = {
    contents: string;
    length: number;
    eol: string;
    lineCount: number;
    history: { fileName: string; diffHistory: string[] }[];
};
type View = {
    relativeWorkspacePath: string;
    ranges: readonly vs.Range[];
    lastViewedAt: number;
    document?: vs.TextDocument;
    closedText?: string[];
};
type Policy = {
    enableRvfTracking?: boolean;
    isFusedCursorPredictionModel?: boolean;
    shouldFetchRvfText?: boolean;
    excludeRecentlyViewedFilesPatterns?: string[];
    useWhitespaceDiffHistory?: boolean;
    includeUnchangedLines?: boolean;
};

function position(p: vs.Position) {
    return { line: p.line + 1, column: p.character + 1 };
}

function wireRange(range: vs.Range) {
    return { startPosition: position(range.start), endPosition: position(range.end) };
}

function diagnosticKey(d: vs.Diagnostic) {
    const { start, end } = d.range;
    return [start.line, start.character, end.line, end.character, d.message].join(':');
}

function errors(doc: vs.TextDocument) {
    return vs.languages.getDiagnostics(doc.uri).filter(d => d.severity === vs.DiagnosticSeverity.Error &&
        [d.range.start, d.range.end].every(p => p.line + 1 < 100000 && p.character + 1 < 10000));
}

export function nearbyErrorKeys(doc: vs.TextDocument, line: number) {
    return errors(doc).filter(d => Math.abs(d.range.start.line - line) <= 1).map(diagnosticKey);
}

function diagnostic(d: vs.Diagnostic) {
    return {
        message: d.message, source: d.source, severity: 1, range: wireRange(d.range),
        relatedInformation: d.relatedInformation?.map(info => ({
            message: info.message, range: wireRange(info.location.range)
        }))
    };
}

function snippet(doc: vs.TextDocument, ranges: readonly vs.Range[]) {
    return ranges.map(range => doc.getText(range).split(/\r?\n/).map(line => {
        if (line.length <= 512) return line;
        const cut = /[\uD800-\uDBFF]/.test(line[511]) ? 511 : 512;
        return line.slice(0, cut) + '...';
    }).join('\n'));
}

function additionalFile(view: View, isOpen: boolean, withText: boolean) {
    const { relativeWorkspacePath, ranges, document, closedText } = view;
    const content = withText ? (document ? snippet(document, ranges) : closedText) : undefined;
    return {
        relativeWorkspacePath, isOpen, lastViewedAt: isOpen ? undefined : view.lastViewedAt,
        visibleRangeContent: content ?? ranges.map(() => ''),
        startLineNumberOneIndexed: ranges.map(r => r.start.line + 1),
        visibleRanges: ranges.map(r => ({ startLineNumber: r.start.line + 1, endLineNumberInclusive: r.end.line + 1 }))
    };
}

export type EditorRequest = NonNullable<Awaited<ReturnType<EditorContext['collect']>>>;

export class EditorContext {
    private versions = new WeakMap<vs.TextDocument, number>();
    private readonly engine = new WorkerEngine(join(__dirname, 'worker.js'));
    private sequence = 0;
    private readonly views = new Map<string, View>();
    private recent?: { document: vs.TextDocument; at: number; keys: string[] };
    private policy?: Policy;
    private pending?: AbortController;
    private nextRefresh = 0;

    constructor(private readonly eligible: (doc: vs.TextDocument) => boolean,
        private readonly path: (doc: vs.TextDocument) => string) {}

    reset(accountChanged = false) {
        if (accountChanged) {
            this.pending?.abort();
            this.pending = undefined;
            this.nextRefresh = 0;
            this.policy = undefined;
        }
        this.engine.notify('reset', {});
        this.versions = new WeakMap();
        this.recent = undefined;
        this.views.clear();
        this.configure();
    }

    dispose() {
        this.pending?.abort();
        this.engine.dispose();
    }

    private historyPolicy() {
        return this.policy && {
            whitespace: this.policy.useWhitespaceDiffHistory === true,
            unchanged: this.policy.includeUnchangedLines === true
        };
    }

    private configure() {
        if (this.policy) this.engine.notify('configure', this.historyPolicy());
        for (const editor of vs.window.visibleTextEditors) this.observe(editor);
    }

    async refresh(token: string) {
        if (this.pending || Date.now() < this.nextRefresh) return;
        const controller = this.pending = new AbortController();
        this.nextRefresh = Date.now() + 60000;
        try {
            const response = await fetch('https://api2.cursor.sh/aiserver.v1.AiService/CppConfig', {
                method: 'POST', redirect: 'error',
                headers: { 'Content-Type': 'application/json', 'Connect-Protocol-Version': '1', Authorization: 'Bearer ' + token },
                body: JSON.stringify({ supportsCpt: true, model: '' }),
                signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)])
            });
            if (!response.ok) return;
            const policy = await response.json() as Policy;
            if (controller.signal.aborted || !policy || typeof policy !== 'object' || Array.isArray(policy)) return;
            this.policy = policy;
            for (const [key, view] of this.views) {
                if (!this.allowedView(view.relativeWorkspacePath)) this.views.delete(key);
                else if (!policy.shouldFetchRvfText) view.closedText = undefined;
            }
            this.configure();
        } catch {
            // The last successful policy remains valid. Never block a suggestion on configuration.
        } finally {
            if (controller === this.pending) this.pending = undefined;
        }
    }

    get fusedCursorPrediction() {
        return this.policy?.isFusedCursorPredictionModel === true;
    }

    private allowedView(path: string) {
        const excluded = this.policy?.excludeRecentlyViewedFilesPatterns;
        return this.policy?.enableRvfTracking === true &&
            !(Array.isArray(excluded) && excluded.some(pattern => typeof pattern === 'string' && path.includes(pattern)));
    }

    private forget(doc: vs.TextDocument) {
        const id = doc.uri.toString();
        this.views.delete(id);
        this.versions.delete(doc);
        this.engine.notify('close', { key: id, forget: true });
        if (this.recent?.document.uri.toString() === id) this.recent = undefined;
    }

    open(doc: vs.TextDocument) {
        if (!this.eligible(doc)) return this.forget(doc);
        const view = this.views.get(doc.uri.toString());
        if (view) {
            view.document = doc;
            view.closedText = undefined;
        }
        const editor = vs.window.visibleTextEditors.find(e => e.document === doc);
        if (editor) this.observe(editor);
    }

    private sync(doc: vs.TextDocument) {
        this.engine.notify('open', { key: doc.uri.toString(), version: doc.version, text: doc.getText() });
        this.versions.set(doc, doc.version);
        if (this.policy) this.engine.notify('configure', this.historyPolicy());
    }

    observe(editor: vs.TextEditor) {
        const doc = editor.document;
        if (!this.eligible(doc)) {
            if (!doc.isClosed) this.forget(doc);
            return;
        }
        if (this.versions.get(doc) !== doc.version) this.sync(doc);
        const path = this.path(doc) + (doc.uri.scheme === 'vscode-notebook-cell' ? '#' + doc.uri.fragment : '');
        if (!this.allowedView(path) || !editor.visibleRanges?.length) return;
        const view = { document: doc, relativeWorkspacePath: path, ranges: editor.visibleRanges, lastViewedAt: Date.now() };
        this.views.set(doc.uri.toString(), view);
        return view;
    }

    close(doc: vs.TextDocument) {
        if (this.versions.delete(doc)) this.engine.notify('close', { key: doc.uri.toString() });
        if (this.recent?.document === doc) this.recent = undefined;
        const view = this.views.get(doc.uri.toString());
        if (view?.document === doc) {
            if (this.policy?.shouldFetchRvfText === true) view.closedText = snippet(doc, view.ranges);
            view.document = undefined;
        }
    }

    change(event: vs.TextDocumentChangeEvent) {
        const doc = event.document;
        const previous = this.versions.get(doc);
        if (!this.eligible(doc)) return this.forget(doc);
        if (previous === undefined || previous === doc.version) return;
        if (previous + 1 !== doc.version || !event.contentChanges.length) return this.sync(doc);
        this.engine.notify('change', {
            key: doc.uri.toString(), path: this.path(doc), version: doc.version,
            changes: event.contentChanges.map(c => ({
                start: c.rangeOffset, length: c.rangeLength, line: c.range.start.line, text: c.text
            }))
        });
        this.versions.set(doc, doc.version);
    }

    rememberErrors(doc: vs.TextDocument) {
        if (!this.eligible(doc)) return;
        const keys = [...new Set(errors(doc).map(diagnosticKey))].slice(0, 10);
        this.recent = keys.length ? { document: doc, at: Date.now(), keys } : undefined;
    }

    private diagnostics(doc: vs.TextDocument, priority?: ReadonlySet<string>) {
        const live = errors(doc);
        // Preserve the diagnostic budget but include the errors that triggered this retry.
        const ordered = priority ? [...live.filter(d => priority.has(diagnosticKey(d))),
            ...live.filter(d => !priority.has(diagnosticKey(d)))] : live;
        const selected = new Map(ordered.slice(0, 10).map(d => [diagnosticKey(d), d]));
        const recent = this.recent;
        if (recent?.document === doc && recent.at > Date.now() - 20000) {
            const unresolved = new Map(live.map(d => [diagnosticKey(d), d]));
            for (const key of recent.keys) {
                const item = unresolved.get(key);
                if (item) selected.set(key, item);
            }
        }
        if (selected.size) return { relativeWorkspacePath: this.path(doc), errors: [...selected.values()].map(diagnostic) };
    }

    private additional(editor: vs.TextEditor) {
        if (!this.policy?.enableRvfTracking) return [];
        const open = [];
        for (const other of vs.window.visibleTextEditors) {
            if (other === editor) continue;
            const view = this.observe(other);
            if (view) open.push(additionalFile(view, true, true));
        }
        const recent = [];
        const since = Date.now() - 15 * 60000;
        for (const [key, view] of this.views) {
            if (view.lastViewedAt < since || (view.document && !this.eligible(view.document))) {
                this.views.delete(key);
                continue;
            }
            if (key === editor.document.uri.toString() || open.some(f => f.relativeWorkspacePath === view.relativeWorkspacePath)) continue;
            recent.push(additionalFile(view, false, this.policy.shouldFetchRvfText === true));
        }
        return [...recent.sort((a, b) => a.lastViewedAt! - b.lastViewedAt!), ...open];
    }

    async collect(editor: vs.TextEditor, line: number, signal: AbortSignal, priority?: ReadonlySet<string>) {
        const doc = editor.document, version = doc.version, key = doc.uri.toString();
        const session = ++this.sequence;
        const { threshold, radius } = fileLimits();
        const prepare = (): Promise<Prepared | null> => this.engine.request('prepare',
            { session, key, version, line, threshold, radius, policy: this.historyPolicy() });
        const release = () => this.engine.notify('release', { session });
        const transient = !this.eligible(doc);
        const versions = this.versions;
        try {
            // Manual suggestions can be requested in languages excluded from automatic tracking.
            if (transient) this.sync(doc);
            else this.observe(editor);
            let source = await prepare();
            if (!source && versions === this.versions && !signal.aborted && !doc.isClosed && doc.version === version) {
                // A lost worker or invalid delta requires one fresh snapshot.
                this.sync(doc);
                source = await prepare();
            }
            signal.throwIfAborted();
            if (!source || versions !== this.versions || doc.isClosed || doc.version !== version) {
                release();
                return;
            }
            const context = {
                additionalFiles: this.additional(editor),
                fileDiffHistories: source.history.map(group => ({ ...group, diffHistoryTimestamps: [] })),
                linterErrors: this.diagnostics(doc, priority)
            };
            return {
                source, context, release,
                replace: (first: number, last: number, text: string): Promise<{ issue?: string; edit?: Edit }> =>
                    this.engine.request('replace', { session, first, last, text }),
                safePrefix: (caret: number): Promise<boolean> => this.engine.request('safePrefix', { session, caret })
            };
        } catch (error) {
            release();
            throw error;
        } finally {
            if (transient && versions === this.versions) this.close(doc);
        }
    }
}
