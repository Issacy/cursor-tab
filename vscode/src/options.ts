import type { Logging } from './logging';
import * as vs from 'vscode';
import { hasApi } from './proposals';

function options(context: vs.ExtensionContext, log: Logging, issue?: string) {
    const config = vs.workspace.getConfiguration('cursorTab');
    const state = (enabled: boolean, reason?: string) => enabled ? reason ?? vs.l10n.t('On') : vs.l10n.t('Off');
    const terminal = config.get<boolean>('terminal.enabled', false) === true;
    const exclude = config.get<boolean>('excludeCopilot', true);
    const remind = config.get<boolean>('remindProposedApi', true);
    return [
        {
            label: vs.l10n.t('Editor suggestions'),
            description: state(config.get<boolean>('editor.enabled', false) === true, issue),
            detail: vs.l10n.t('Applies to all trusted windows, including standalone files, across restarts.'),
            run: () => vs.commands.executeCommand('cursorTab.toggle')
        },
        {
            label: vs.l10n.t('Terminal suggestions'),
            description: state(terminal, issue),
            detail: hasApi(context, 'terminalCompletionProvider')
                ? vs.l10n.t('Send the current command line to Cursor in trusted windows.')
                : vs.l10n.t('Requires authorization for {0}.', 'terminalCompletionProvider'),
            run: () => vs.commands.executeCommand('cursorTab.toggleTerminal')
        },
        {
            label: vs.l10n.t('Exclude Copilot suggestions'),
            description: state(exclude),
            detail: hasApi(context, 'inlineCompletionsAdditions')
                ? vs.l10n.t('Applies only where Cursor Tab editor suggestions are enabled.')
                : vs.l10n.t('Requires authorization for {0}.', 'inlineCompletionsAdditions'),
            run: () => config.update('excludeCopilot', !exclude, vs.ConfigurationTarget.Global)
        },
        {
            label: vs.l10n.t('Proposed API reminders'),
            description: state(remind),
            detail: vs.l10n.t('Prompt at startup when Proposed API permissions are missing.'),
            run: () => config.update('remindProposedApi', !remind, vs.ConfigurationTarget.Global)
        },
        {
            label: vs.l10n.t('Debug logging'),
            description: state(log.enabled),
            detail: vs.l10n.t('Log timing and outcomes in this window until reload. File and command contents are excluded.'),
            run: () => vs.commands.executeCommand('cursorTab.toggleLog')
        }
    ];
}

export function showOptions(context: vs.ExtensionContext, log: Logging, loginIssue: () => string | undefined,
    onLoginChanged: vs.Event<void>) {
    const picker = vs.window.createQuickPick<ReturnType<typeof options>[number]>();
    picker.title = vs.l10n.t('Cursor Tab Options');
    picker.placeholder = vs.l10n.t('Select an option to toggle it');
    picker.matchOnDetail = true;
    picker.ignoreFocusOut = true;
    picker.items = options(context, log, loginIssue());
    let closed = false;

    function refresh() {
        if (closed) return;
        const index = picker.items.indexOf(picker.activeItems[0]);
        picker.items = options(context, log, loginIssue());
        if (index >= 0) picker.activeItems = [picker.items[index]];
    }

    const changes = vs.workspace.onDidChangeConfiguration(event => {
        if (!picker.busy && event.affectsConfiguration('cursorTab')) refresh();
    });
    const login = onLoginChanged(() => { if (!picker.busy) refresh(); });
    picker.onDidHide(() => {
        closed = true;
        login.dispose();
        changes.dispose();
        picker.dispose();
    });
    picker.onDidAccept(async () => {
        const choice = picker.activeItems[0];
        if (!choice || closed || picker.busy) return;
        picker.busy = true;
        try {
            await choice.run();
        } catch {
            void vs.window.showErrorMessage(vs.l10n.t('Cursor Tab: Could not update this option.'));
        } finally {
            if (!closed) {
                picker.busy = false;
                refresh();
            }
        }
    });
    picker.show();
}
