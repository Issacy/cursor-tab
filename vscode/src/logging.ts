import * as vs from 'vscode';

export type DecodeIssue = 'missing-text' | 'candidate-limit' | 'size-limit' | 'after-end' | 'frame-flag'
    | 'invalid-json' | 'frame-shape' | 'flag-type' | 'server-error' | 'nested-edit' | 'missing-range'
    | 'duplicate-range' | 'range-type' | 'text-type' | 'truncated-frame' | 'unclosed-edit' | 'missing-end';

export type EditorOrigin = 'auto' | 'manual' | 'continuation';
type Origin = EditorOrigin | 'terminal';
type Outcome = 'cancelled' | 'stale' | 'timeout' | 'denied' | 'failed' | 'inline' | 'next-edit'
    | 'terminal-suggestion' | 'terminal-filtered' | 'no-frames' | 'no-text' | 'cursor-only'
    | 'empty-text' | 'unchanged' | 'disabled' | 'untrusted' | 'selection' | 'checking' | 'signed-out' | 'unavailable'
    | 'language' | 'protected-file' | 'size' | 'inactive' | 'terminal-input' | 'undo-redo' | 'multi-change';

// Only local labels and counters cross the output boundary. Never stringify a frame or error.
export class Trace {
    private readonly started = performance.now();
    stage: 'prepare' | 'request' | 'stream' | 'decode' | 'plan' | 'present' = 'prepare';
    status?: number;
    frames = 0;
    texts = 0;
    ranges = 0;
    targets = 0;
    other = 0;
    candidates = 0;
    edits = 0;
    emptyText = false;

    constructor(private readonly write: (line: string) => void) {
        write('start');
    }

    connection?: 'new' | 'reused';
    private firstEditMs?: number;
    private firstPresentMs?: number;
    private firstShownMs?: number;

    completedEdit() {
        this.firstEditMs ??= Math.round(performance.now() - this.started);
    }

    presented() {
        this.firstPresentMs ??= Math.round(performance.now() - this.started);
    }

    bytes = 0;
    private responseMs?: number;
    private begins = 0;
    private ends = 0;
    private stripEol = 0;
    private detail = '';

    snapshot(line: number, column: number, text: string) {
        this.write(`request caret=${line + 1}:${column + 1} chars=${text.length} eol=${text.includes('\r\n') ? 'CRLF' : 'LF'}`);
    }

    response(status: number) {
        this.status = status;
        this.responseMs = Math.round(performance.now() - this.started);
    }

    rangesForPlan(lines: number, items: { first?: number; last?: number; text: string }[]) {
        const spans = items.map(({ first, last, text }) =>
            `${first ?? '-'}..${last ?? '-'}(${text.length})`);
        this.write(`plan lines=${lines} spans=${spans.join(',') || '-'}`);
    }

    decodeError(reason: DecodeIssue) {
        this.detail = ` issue=${reason} frame=${this.frames}`;
    }

    rejected(index: number, reason: string, keep: boolean) {
        const known = ['missing-text', 'invalid-range', 'ambiguous-empty', 'nonpositive', 'reversed', 'out-of-bounds', 'overlap'];
        this.detail = ` candidate=${index + 1} issue=${known.includes(reason) ? reason : 'unknown'} fallback=${keep ? 'caret' : 'none'}`;
    }

    planned(edits: { start: number; end: number; text: string }[]) {
        if (!edits.length) return;
        this.write('offsets=' + edits.map(e => `${e.start}..${e.end}(${e.text.length})`).join(','));
    }

    event(action: 'inline-provided' | 'inline-shown' | 'jump' | 'next-queued' | 'edit-matched' | 'prefix-matched') {
        if (action === 'inline-shown' && this.firstShownMs === undefined) {
            this.firstShownMs = Math.round(performance.now() - this.started);
            this.write('event=inline-shown firstShownMs=' + this.firstShownMs);
            return;
        }
        this.write(`event=${action}`);
    }

    frame(msg: Record<string, unknown>) {
        this.frames++;
        if (msg.beginEdit) this.begins++;
        if (msg.doneEdit) this.ends++;
        if (msg.shouldRemoveLeadingEol) this.stripEol++;
        if ('text' in msg) this.texts++;
        if ('rangeToReplace' in msg) this.ranges++;
        if ('cursorPredictionTarget' in msg) this.targets++;
        if (!('text' in msg || 'rangeToReplace' in msg || 'cursorPredictionTarget' in msg ||
              'beginEdit' in msg || 'doneEdit' in msg)) this.other++;
    }

    empty() {
        if (this.candidates) this.finish(this.emptyText ? 'empty-text' : 'unchanged');
        else if (!this.frames) this.finish('no-frames');
        else this.finish(this.targets ? 'cursor-only' : 'no-text');
    }

    failure(signal: AbortSignal, denied: boolean) {
        if (signal.aborted && ['document-changed', 'selection-changed', 'editor-changed', 'dismissed',
            'settings-changed', 'superseded', 'sign-out', 'reset'].includes(signal.reason)) {
            this.detail += ' cause=' + signal.reason;
        }
        if (signal.aborted) this.finish(signal.reason?.name === 'TimeoutError' ? 'timeout' : 'cancelled');
        else this.finish(denied ? 'denied' : 'failed');
    }

    finish(outcome: Outcome) {
        if (outcome === 'language') this.detail = ' setting=cursorTab.editor.enabledLanguages';
        if (outcome === 'size') this.detail = ' setting=cursorTab.editor.maxFileChars';
        if (outcome === 'protected-file') this.detail = ' setting=cursorTab.editor.excludeGlobs';
        this.write(`result=${outcome} stage=${this.stage} ms=${Math.round(performance.now() - this.started)}` +
            ` http=${this.status ?? '-'} frames=${this.frames} text=${this.texts} ranges=${this.ranges}` +
            ` targets=${this.targets} other=${this.other} candidates=${this.candidates} edits=${this.edits}` +
            ` bytes=${this.bytes} headersMs=${this.responseMs ?? '-'} begin=${this.begins} done=${this.ends} stripEol=${this.stripEol}` +
            ' connection=' + (this.connection ?? '-') + ' firstEditMs=' + (this.firstEditMs ?? '-') +
            ' firstPresentMs=' + (this.firstPresentMs ?? '-') + ' firstShownMs=' + (this.firstShownMs ?? '-') + this.detail);
    }
}

export function registerLogging(context: vs.ExtensionContext) {
    let output: vs.OutputChannel | undefined;
    let session = 0;
    let sequence = 0;
    const channel = () => output ??= vs.window.createOutputChannel('Cursor Tab');
    let enabled = false;

    context.subscriptions.push(
        vs.commands.registerCommand('cursorTab.toggleLog', () => {
            enabled = !enabled;
            session++;
            if (enabled) {
                channel().appendLine(vs.l10n.t('Cursor Tab diagnostic logging enabled for this window until reload.'));
                channel().show(true);
            } else output?.appendLine(vs.l10n.t('Cursor Tab diagnostic logging disabled.'));
        }),
        vs.commands.registerCommand('cursorTab.showLog', () => channel().show(true)),
        { dispose() { enabled = false; session++; output?.dispose(); } }
    );
    return {
        get enabled() { return enabled; },
        begin(origin: Origin) {
            if (!enabled) return;
            const generation = session;
            const id = ++sequence;
            return new Trace(line => {
                if (generation === session) output?.appendLine(`${new Date().toISOString()} #${id} ${origin} ${line}`);
            });
        }
    };
}

export type Logging = ReturnType<typeof registerLogging>;
