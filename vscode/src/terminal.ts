import type { Connections } from './connections';
import type { Logging } from './logging';
import * as vs from 'vscode';
import { setTimeout as delay } from 'node:timers/promises';
import { hasApi } from './proposals';
import { snapshot, suggestion } from './suggestions';
import { predict, TabDenied } from './transport';

type TerminalProvider = {
    provideTerminalCompletions(terminal: vs.Terminal,
        input: { commandLine: string; cursorIndex: number },
        cancel: vs.CancellationToken): Promise<NonNullable<ReturnType<typeof suggestion>>[]>;
};

type Register = (provider: TerminalProvider, ...triggers: string[]) => vs.Disposable;

export function registerTerminal(context: vs.ExtensionContext, secret: string, denied: () => void, log: Logging,
    sessionSignal: () => AbortSignal, connections: Connections) {
    const { commands, workspace, window } = vs;
    const register = (window as typeof window & { registerTerminalCompletionProvider?: Register })
        .registerTerminalCompletionProvider;
    const supported = hasApi(context, 'terminalCompletionProvider') && !!register;
    const config = () => workspace.getConfiguration('cursorTab');
    const enabled = () => config().get<boolean>('terminal.enabled', false) === true;
    let controller: AbortController | undefined;
    let registration: vs.Disposable | undefined;
    let paused = false;

    function cancel() {
        controller?.abort();
        controller = undefined;
    }

    function local() {
        return workspace.isTrusted && !vs.env.remoteName;
    }

    function available(terminal: vs.Terminal) {
        return local() && !paused && enabled() && terminal === window.activeTerminal &&
            !!terminal.shellIntegration && !terminal.exitStatus;
    }

    const provider: TerminalProvider = {
        async provideTerminalCompletions(terminal, input, token) {
            cancel();
            if (token.isCancellationRequested || !available(terminal)) return [];
            const trace = log.begin('terminal');
            const doc = snapshot(input.commandLine, input.cursorIndex, terminal.state.shell ?? '');
            if (!doc) { trace?.finish('terminal-input'); return []; }
            const current = controller = new AbortController();
            const signal = AbortSignal.any([current.signal, AbortSignal.timeout(5000)]);
            const listener = token.onCancellationRequested(() => current.abort());
            try {
                await delay(140, undefined, { signal });
                const credential = await context.secrets.get(secret);
                if (signal.aborted || !available(terminal)) {
                    trace?.finish(signal.reason?.name === 'TimeoutError' ? 'timeout' : 'cancelled');
                    return [];
                }
                if (!credential) throw new TabDenied();
                const edits = await predict(connections, doc, credential, signal, trace);
                if (signal.aborted || !available(terminal)) {
                    trace?.finish(signal.reason?.name === 'TimeoutError' ? 'timeout' : 'cancelled');
                    return [];
                }
                const result = suggestion(doc, edits);
                if (!edits.length) trace?.empty();
                else trace?.finish(result ? 'terminal-suggestion' : 'terminal-filtered');
                return result ? [result] : [];
            } catch (error) {
                trace?.failure(signal, error instanceof TabDenied);
                if (!signal.aborted && error instanceof TabDenied) denied();
                return [];
            } finally {
                listener.dispose();
                if (controller === current) controller = undefined;
            }
        }
    };

    function disposeProvider() {
        cancel();
        registration?.dispose();
        registration = undefined;
    }

    function refresh() {
        if (!supported || !enabled() || !local() || paused) return disposeProvider();
        if (!registration) {
            try {
                registration = register!(provider, ' ', '-');
            } catch {
                void window.showWarningMessage(vs.l10n.t('Cursor Tab: Terminal API unavailable. Check proposed API access and restart VS Code.'));
            }
        }
    }

    async function toggle() {
        const signal = sessionSignal();
        if (signal.aborted) return;
        if (enabled()) {
            await config().update('terminal.enabled', false, vs.ConfigurationTarget.Global);
            refresh();
            void window.showInformationMessage(vs.l10n.t('Cursor Tab: Terminal suggestions off.'));
            return;
        }
        if (!supported) return commands.executeCommand('cursorTab.enableProposedApi');
        if (!local()) return window.showInformationMessage(vs.l10n.t('Cursor Tab: Open a trusted local window first.'));
        const signedIn = !!await context.secrets.get(secret);
        if (signal.aborted) return;
        if (!signedIn) return commands.executeCommand('cursorTab.signIn');
        const answer = await window.showWarningMessage(vs.l10n.t('Enable Cursor Tab terminal suggestions?'), {
            modal: true,
            detail: vs.l10n.t('In trusted local windows, the current command line (including arguments) and caret position will be sent to Cursor. This stays enabled across restarts. Filters cannot detect all secrets. Turn off before entering credentials.')
        }, vs.l10n.t('Enable'));
        if (signal.aborted || answer !== vs.l10n.t('Enable') || !local()) return;
        paused = false;
        await config().update('terminal.enabled', true, vs.ConfigurationTarget.Global);
        refresh();
        if (registration) {
            const suggest = workspace.getConfiguration('terminal.integrated.suggest');
            if (suggest.get('enabled') === false) {
                const open = await window.showInformationMessage(vs.l10n.t('Cursor Tab: Enable VS Code terminal suggestions to see results.'), vs.l10n.t('Open Settings'));
                if (open) await commands.executeCommand('workbench.action.openSettings', 'terminal.integrated.suggest.enabled');
            } else {
                void window.showInformationMessage(vs.l10n.t('Cursor Tab: Terminal suggestions on. Press Ctrl+Space in an integrated shell.'));
            }
        }
    }

    context.subscriptions.push(
        commands.registerCommand('cursorTab.toggleTerminal', toggle),
        workspace.onDidChangeConfiguration(event => {
            if (event.affectsConfiguration('cursorTab.terminal.enabled')) refresh();
        }),
        window.onDidChangeActiveTerminal(cancel),
        window.onDidCloseTerminal(terminal => { if (terminal === window.activeTerminal) cancel(); }),
        { dispose: disposeProvider }
    );
    refresh();
    return {
        pause() { paused = true; disposeProvider(); },
        resume() { paused = false; refresh(); }
    };
}
