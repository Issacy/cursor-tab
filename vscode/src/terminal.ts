import type { Connections } from './connections';
import type { Logging } from './logging';
import * as vs from 'vscode';
import { setTimeout as delay } from 'node:timers/promises';
import { hasApi } from './proposals';
import { requestTimeoutMs, suggestionDebounceMs } from './limits';
import { snapshot, suggestion } from './suggestions';
import { predict, TabDenied } from './transport';

type TerminalProvider = {
    provideTerminalCompletions(terminal: vs.Terminal,
        input: { commandLine: string; cursorIndex: number },
        cancel: vs.CancellationToken): Promise<NonNullable<ReturnType<typeof suggestion>>[]>;
};

type Register = (provider: TerminalProvider, ...triggers: string[]) => vs.Disposable;

export function registerTerminal(context: vs.ExtensionContext, readToken: () => Promise<string | undefined>, denied: () => void, log: Logging,
    sessionSignal: () => AbortSignal, connections: Connections) {
    const { commands, workspace, window } = vs;
    const register = (window as typeof window & { registerTerminalCompletionProvider?: Register })
        .registerTerminalCompletionProvider;
    const supported = hasApi(context, 'terminalCompletionProvider') && !!register;
    const config = () => workspace.getConfiguration('cursorTab');
    const enabled = () => config().get<boolean>('terminal.enabled', false) === true;
    let controller: AbortController | undefined;
    let registration: vs.Disposable | undefined;
    let paused = true;

    function cancel(reason: 'superseded' | 'provider-disabled' | 'terminal-changed') {
        controller?.abort(reason);
        controller = undefined;
    }

    function unavailable(terminal: vs.Terminal) {
        if (!workspace.isTrusted) return 'untrusted';
        if (paused) return 'paused';
        if (!enabled()) return 'provider-disabled';
        if (terminal !== window.activeTerminal || terminal.exitStatus) return 'inactive';
    }

    const provider: TerminalProvider = {
        async provideTerminalCompletions(terminal, input, token) {
            cancel('superseded');
            const trace = log.begin('terminal');
            if (token.isCancellationRequested) { trace?.cancelled('token-cancelled'); return []; }
            const reason = unavailable(terminal);
            if (reason) { trace?.finish(reason); return []; }
            const doc = snapshot(input.commandLine, input.cursorIndex, terminal.state.shell ?? '', trace);
            if (!doc) { trace?.finish('terminal-input'); return []; }
            const current = controller = new AbortController();
            let signal = current.signal;
            const listener = token.onCancellationRequested(() => current.abort('token-cancelled'));
            try {
                trace?.start();
                if (trace) trace.stage = 'debounce';
                const debounce = suggestionDebounceMs();
                if (debounce) await delay(debounce, undefined, { signal });
                signal = AbortSignal.any([signal, AbortSignal.timeout(requestTimeoutMs)]);
                if (trace) { trace.terminalDebounced(); trace.stage = 'prepare'; }
                const credential = await readToken();
                signal.throwIfAborted();
                if (!credential) { trace?.finish('signed-out'); return []; }
                const skip = unavailable(terminal);
                if (skip) { trace?.finish(skip); return []; }
                const edits = await predict(connections, doc, credential, signal, trace);
                signal.throwIfAborted();
                const stale = unavailable(terminal);
                if (stale) { trace?.finish(stale); return []; }
                const result = suggestion(doc, edits, trace);
                if (!edits.length) trace?.empty();
                else trace?.finish(result ? 'terminal-suggestion' : 'terminal-filtered');
                return result ? [result] : [];
            } catch (error) {
                trace?.failure(signal, error instanceof TabDenied, error);
                if (!signal.aborted && error instanceof TabDenied) denied();
                return [];
            } finally {
                listener.dispose();
                if (controller === current) controller = undefined;
            }
        }
    };

    function disposeProvider() {
        cancel('provider-disabled');
        registration?.dispose();
        registration = undefined;
    }

    function refresh() {
        if (!supported || !enabled() || !workspace.isTrusted || paused) return disposeProvider();
        if (!registration) {
            try {
                registration = register!(provider, ' ', '-');
            } catch {
                void window.showWarningMessage(vs.l10n.t('Cursor Tab: Terminal suggestions unavailable. Check Proposed API access and restart VS Code.'));
            }
        }
    }

    async function toggle() {
        const signal = sessionSignal();
        if (signal.aborted) return;
        if (enabled()) {
            await config().update('terminal.enabled', false, vs.ConfigurationTarget.Global);
            refresh();
            return;
        }
        if (!supported) return commands.executeCommand('cursorTab.enableProposedApi');
        if (!workspace.isTrusted) return window.showInformationMessage(vs.l10n.t('Cursor Tab: Open a trusted window first.'));
        const signedIn = !!await readToken();
        if (signal.aborted) return;
        if (!signedIn) return commands.executeCommand('cursorTab.signIn');
        const answer = await window.showWarningMessage(vs.l10n.t('Enable Cursor Tab terminal suggestions?'), {
            modal: true,
            detail: vs.l10n.t('In trusted windows, Cursor receives the current command line exactly as typed, including any passwords or tokens, and the caret position. Turn this off before entering credentials. This stays enabled across restarts.')
        }, vs.l10n.t('Enable'));
        if (signal.aborted || answer !== vs.l10n.t('Enable') || !workspace.isTrusted) return;
        await config().update('terminal.enabled', true, vs.ConfigurationTarget.Global);
        refresh();
        if (registration) {
            const suggest = workspace.getConfiguration('terminal.integrated.suggest');
            if (suggest.get('enabled') === false) {
                const open = await window.showInformationMessage(vs.l10n.t('Cursor Tab: Enable VS Code terminal suggestions to see results.'), vs.l10n.t('Open Settings'));
                if (open) await commands.executeCommand('workbench.action.openSettings', 'terminal.integrated.suggest.enabled');
            }
        }
    }

    context.subscriptions.push(
        commands.registerCommand('cursorTab.toggleTerminal', toggle),
        workspace.onDidChangeConfiguration(event => {
            if (event.affectsConfiguration('cursorTab.terminal.enabled')) refresh();
        }),
        window.onDidChangeActiveTerminal(() => cancel('terminal-changed')),
        window.onDidCloseTerminal(terminal => { if (terminal === window.activeTerminal) cancel('terminal-changed'); }),
        { dispose: disposeProvider }
    );
    refresh();
    return {
        get registered() { return !!registration; },
        get enabled() { return enabled(); },
        supported,
        pause() { paused = true; disposeProvider(); },
        resume() { paused = false; refresh(); }
    };
}
