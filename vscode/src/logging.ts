import * as vs from 'vscode';

type Origin = 'auto' | 'manual' | 'terminal';
type Outcome = 'cancelled' | 'stale' | 'timeout' | 'denied' | 'failed' | 'inline' | 'next-edit'
    | 'terminal-suggestion' | 'terminal-filtered' | 'no-frames' | 'no-text' | 'cursor-only'
    | 'empty-text' | 'unchanged' | 'disabled' | 'outside-project' | 'selection'
    | 'language' | 'size' | 'protected-file' | 'inactive' | 'terminal-input';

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

    frame(msg: Record<string, unknown>) {
        this.frames++;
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
        if (signal.aborted) this.finish(signal.reason?.name === 'TimeoutError' ? 'timeout' : 'cancelled');
        else this.finish(denied ? 'denied' : 'failed');
    }

    finish(outcome: Outcome) {
        this.write(`result=${outcome} stage=${this.stage} ms=${Math.round(performance.now() - this.started)}` +
            ` http=${this.status ?? '-'} frames=${this.frames} text=${this.texts} ranges=${this.ranges}` +
            ` targets=${this.targets} other=${this.other} candidates=${this.candidates} edits=${this.edits}`);
    }
}

export function registerLogging(context: vs.ExtensionContext) {
    let output: vs.OutputChannel | undefined;
    let session = 0;
    let sequence = 0;
    const config = () => vs.workspace.getConfiguration('cursorTab');
    const channel = () => output ??= vs.window.createOutputChannel('Cursor Tab');
    let enabled = false;

    function refresh() {
        const next = config().get<boolean>('verbose', false) === true;
        if (next === enabled) return;
        enabled = next;
        session++;
        if (enabled) channel().appendLine(vs.l10n.t('Cursor Tab diagnostic logging enabled.'));
        else output?.appendLine(vs.l10n.t('Cursor Tab diagnostic logging disabled.'));
    }

    async function show() {
        refresh();
        if (!enabled) {
            const enable = vs.l10n.t('Enable');
            const choice = await vs.window.showInformationMessage(
                vs.l10n.t('Enable diagnostic logging for Cursor Tab?'), enable);
            if (choice !== enable) return;
            await config().update('verbose', true, vs.ConfigurationTarget.Global);
            refresh();
        }
        channel().show(true);
    }

    context.subscriptions.push(
        vs.commands.registerCommand('cursorTab.showLog', show),
        vs.workspace.onDidChangeConfiguration(event => {
            if (event.affectsConfiguration('cursorTab.verbose')) refresh();
        }),
        { dispose() { enabled = false; session++; output?.dispose(); } }
    );
    refresh();
    return {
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
