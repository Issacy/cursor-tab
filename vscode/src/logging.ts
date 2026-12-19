import { fileLimits } from './limits';
import * as vs from 'vscode';

export type DecodeIssue = 'missing-text' | 'candidate-limit' | 'size-limit' | 'after-end' | 'frame-flag'
    | 'invalid-json' | 'frame-shape' | 'flag-type' | 'server-error' | 'nested-edit' | 'missing-range'
    | 'duplicate-range' | 'range-type' | 'text-type' | 'truncated-frame' | 'unclosed-edit' | 'missing-end';

export type TerminalFilterReason = 'invalid-caret' | 'blank' | 'multiline' | 'control-character' | 'replacement' | 'off-caret';
export type EditorOrigin = 'auto' | 'manual' | 'continuation' | 'jump' | 'lint';
export type InputTime = { at: number; generation: number };
type Origin = EditorOrigin | 'terminal';
type Outcome = 'queued' | 'cancelled' | 'stale' | 'timeout' | 'denied' | 'failed' | 'inline' | 'next-edit'
    | 'terminal-suggestion' | 'terminal-filtered' | 'no-frames' | 'no-text' | 'cursor-only'
    | 'empty-text' | 'unchanged' | 'disabled' | 'untrusted' | 'selection' | 'checking' | 'signed-out' | 'unavailable'
    | 'language' | 'protected-file' | 'size' | 'inactive' | 'terminal-input' | 'multi-change' | 'provider-disabled' | 'paused';

const causes = ['document-changed', 'selection-changed', 'editor-changed', 'dismissed', 'settings-changed',
    'superseded', 'sign-out', 'reset', 'credentials-changed', 'terminal-changed', 'provider-disabled',
    'token-cancelled', 'retracted', 'apply-failed', 'failed', 'workspace-changed'] as const;
export type CancelCause = typeof causes[number];
type Action = 'cache-track' | 'cache-hit' | 'cache-miss' | 'jump-ready' | 'jump-skipped' | 'jump-accepted' | 'inline-triggered' | 'inline-provided' | 'inline-shown' | 'inline-ended' | 'jump' | 'next-queued'
    | 'edit-matched' | 'prefix-matched' | 'accepted' | 'dismissed' | 'cancelled';
type EndReason = 'dismiss-command' | 'rejected' | 'ignored' | 'unknown' | 'replaced' | 'typing';
const networkCodes = new Set(['ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'EPIPE', 'ENOTFOUND', 'EAI_AGAIN',
    'EHOSTUNREACH', 'ENETUNREACH', 'ERR_HTTP2_STREAM_CANCEL', 'ERR_HTTP2_STREAM_ERROR', 'ERR_HTTP2_SESSION_ERROR', 'ERR_HTTP2_GOAWAY_SESSION',
    'ERR_TLS_CERT_ALTNAME_INVALID', 'CERT_HAS_EXPIRED', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE']);

type Environment = {
    auth: 'checking' | 'missing' | 'ready' | 'unavailable' | 'denied';
    editor: boolean;
    inlineEdits: boolean;
    exclusion: boolean;
    terminal: { enabled: boolean; registered: boolean; supported: boolean };
};

function environmentLines(context: vs.ExtensionContext, state: Environment) {
    const { workspace, window } = vs;
    const remote = vs.env.remoteName;
    const kind = !remote ? 'local' : ['ssh-remote', 'wsl', 'dev-container', 'codespaces', 'tunnel'].includes(remote) ? remote : 'other';
    const editor = workspace.getConfiguration('editor', window.activeTextEditor?.document);
    const terminal = workspace.getConfiguration('terminal.integrated.suggest');
    const quick = terminal.get<boolean | Record<string, unknown>>('quickSuggestions');
    const flag = (value: unknown) => typeof value === 'boolean' ? value : '-';
    const mode = (key: string) => {
        if (typeof quick === 'boolean') return quick && key !== 'unknown' ? 'on' : 'off';
        const value = quick?.[key];
        return value === 'on' || value === 'off' ? value : flag(value);
    };
    return [
        'extension=' + context.extension.packageJSON.version + ' vscode=' + vs.version +
            ' trusted=' + workspace.isTrusted + ' remote=' + kind + ' auth=' + state.auth,
        'editor enabled=' + state.editor + ' inlineSuggest=' + flag(editor.get('inlineSuggest.enabled', true)) +
            ' copilotExclusion=' + state.exclusion,
        'terminal enabled=' + state.terminal.enabled + ' providerRegistered=' + state.terminal.registered +
            ' suggest=' + flag(terminal.get('enabled')) + ' shellIntegrationActive=' +
            (window.activeTerminal ? !!window.activeTerminal.shellIntegration : '-'),
        'terminal quickSuggestions commands=' + mode('commands') + ' arguments=' + mode('arguments') +
            ' unknown=' + mode('unknown') + ' suggestOnTriggerCharacters=' + flag(terminal.get('suggestOnTriggerCharacters')),
        'proposed inlineEdits=' + state.inlineEdits + ' terminal=' + state.terminal.supported
    ];
}

// Only local labels and counters cross the output boundary. Never stringify a frame or error.
export class Trace {
    private readonly started = performance.now();
    private linked = false;
    stage: 'debounce' | 'prepare' | 'request' | 'stream' | 'decode' | 'plan' | 'present' = 'prepare';
    status?: number;
    frames = 0;
    texts = 0;
    ranges = 0;
    targets = 0;
    other = 0;
    candidates = 0;
    edits = 0;
    emptyText = false;

    constructor(private readonly write: (line: string) => void, readonly id: number, readonly generation: number,
        private readonly inputAt?: number, parent?: Trace) {
        if (inputAt !== undefined) this.debounceMs = Math.round(this.started - inputAt);
        if (parent && parent.generation === generation) {
            this.linked = true;
            write('start parent=' + parent.id);
        }
    }

    start() {
        if (!this.linked) this.write('start');
    }

    connection?: 'new' | 'reused';
    connectMs?: number;
    private debounceMs?: number;
    private firstDataMs?: number;
    private firstEditMs?: number;
    private firstPresentMs?: number;
    private firstShownMs?: number;

    terminalDebounced() {
        this.debounceMs = Math.round(performance.now() - this.started);
    }

    receivedData() {
        this.firstDataMs ??= Math.round(performance.now() - this.started);
    }

    completedEdit() {
        this.firstEditMs ??= Math.round(performance.now() - this.started);
    }

    private position(index: number) {
        return ' edit=' + index + '/' + (this.edits || '?');
    }

    presented(kind: 'ghost' | 'edit' | 'decoration', index: number, callback: boolean) {
        this.firstPresentMs ??= Math.round(performance.now() - this.started);
        this.write('event=preview kind=' + kind + this.position(index) + ' visibility=' + (callback ? 'callback' : 'unavailable'));
    }

    bytes = 0;
    private responseMs?: number;
    private begins = 0;
    private ends = 0;
    private stripEol = 0;
    private detail = '';

    snapshot(line: number, column: number, length: number, eol: string, sentChars: number) {
        this.write(`request caret=${line + 1}:${column + 1} chars=${length} eol=${eol === '\r\n' ? 'CRLF' : 'LF'} sentChars=${sentChars}`);
    }

    context(patches: number, errors: number, files: number) {
        this.write(`context patches=${patches} errors=${errors} files=${files}`);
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

    event(action: Action, index: number, reason?: CancelCause | EndReason) {
        let detail = this.position(index);
        if (action === 'inline-shown' && this.firstShownMs === undefined) {
            const now = performance.now();
            this.firstShownMs = Math.round(now - this.started);
            detail = ' firstShownMs=' + this.firstShownMs + detail;
            if (this.inputAt !== undefined) detail += ' inputToShownMs=' + Math.round(now - this.inputAt);
        }
        this.write('event=' + action + detail + (reason ? ' reason=' + reason : ''));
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

    cancelled(cause: CancelCause) {
        this.detail += ' cause=' + cause;
        this.finish('cancelled');
    }

    failure(signal: AbortSignal, denied: boolean, error?: unknown) {
        if (signal.aborted) {
            if (signal.reason?.name === 'TimeoutError') return this.finish('timeout');
            // Controllers are internal. Never log an AbortError or arbitrary exception.
            const cause = causes.find(value => signal.reason === value);
            if (cause) return this.cancelled(cause);
            return this.finish('cancelled');
        }
        const outer = error as NodeJS.ErrnoException | undefined;
        const inner = outer?.cause as NodeJS.ErrnoException | undefined;
        const code = [inner?.code, outer?.code].find(value => value && networkCodes.has(value));
        if (code) this.detail += ' code=' + code;
        this.finish(denied ? 'denied' : 'failed');
    }

    filter(reason: TerminalFilterReason): undefined {
        this.detail += ' reason=' + reason;
        return undefined;
    }

    finish(outcome: Outcome, doc?: vs.TextDocument) {
        if (outcome === 'language') {
            const id = doc?.languageId;
            this.detail = ' setting=cursorTab.editor.enabledLanguages language=' +
                (id && /^[a-z0-9_+.-]{1,48}$/i.test(id) ? id : 'other');
        }
        if (outcome === 'size' && doc) {
            const chars = doc.offsetAt(doc.lineAt(doc.lineCount - 1).range.end);
            const limit = fileLimits().limit;
            this.detail = ' setting=cursorTab.editor.maxFileChars chars=' + chars + ' limit=' + Number(limit);
        }
        if (outcome === 'protected-file') this.detail = ' setting=cursorTab.editor.excludeGlobs';
        if (this.stage === 'debounce') this.debounceMs ??= Math.round(performance.now() - this.started);
        if (this.stage === 'prepare' || this.stage === 'debounce') {
            this.write('result=' + outcome + ' stage=' + this.stage +
                (this.debounceMs !== undefined ? ' debounceMs=' + this.debounceMs : '') + this.detail);
            return;
        }
        this.write(`result=${outcome} stage=${this.stage} ms=${Math.round(performance.now() - this.started)}` +
            ` http=${this.status ?? '-'} frames=${this.frames} text=${this.texts} ranges=${this.ranges}` +
            ` targets=${this.targets} other=${this.other} candidates=${this.candidates} edits=${this.edits}` +
            ` bytes=${this.bytes} headersMs=${this.responseMs ?? '-'} begin=${this.begins} done=${this.ends} stripEol=${this.stripEol}` +
            ' connection=' + (this.connection ?? '-') + ' firstEditMs=' + (this.firstEditMs ?? '-') +
            ' firstPresentMs=' + (this.firstPresentMs ?? '-') + ' firstShownMs=' + (this.firstShownMs ?? '-') +
            ' debounceMs=' + (this.debounceMs ?? '-') + ' connectMs=' + (this.connectMs ?? '-') +
            ' firstDataMs=' + (this.firstDataMs ?? '-') + this.detail);
    }
}

export function registerLogging(context: vs.ExtensionContext, environment: () => Environment) {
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
                for (const line of environmentLines(context, environment())) channel().appendLine('env ' + line);
                channel().show(true);
            } else output?.appendLine(vs.l10n.t('Cursor Tab diagnostic logging disabled.'));
        }),
        vs.commands.registerCommand('cursorTab.showLog', () => channel().show(true)),
        { dispose() { enabled = false; session++; output?.dispose(); } }
    );
    return {
        get enabled() { return enabled; },
        inputTime(): InputTime | undefined {
            return enabled ? { at: performance.now(), generation: session } : undefined;
        },
        begin(origin: Origin, parent?: Trace, input?: InputTime) {
            if (!enabled || (input && input.generation !== session)) return;
            const generation = session;
            const id = ++sequence;
            return new Trace(line => {
                if (generation === session) output?.appendLine(`${new Date().toISOString()} #${id} ${origin} ${line}`);
            }, id, generation, input?.at, parent);
        }
    };
}

export type Logging = ReturnType<typeof registerLogging>;
