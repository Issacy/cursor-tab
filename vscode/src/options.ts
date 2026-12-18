import * as vs from 'vscode';
import { hasApi } from './proposals';

export async function showOptions(context: vs.ExtensionContext, editorEnabled: boolean) {
    const config = vs.workspace.getConfiguration('cursorTab');
    const state = (enabled: boolean) => enabled ? vs.l10n.t('On') : vs.l10n.t('Off');
    const terminal = config.get<boolean>('terminal.enabled', false) === true;
    const exclude = config.get<boolean>('excludeCopilot', true);
    const remind = config.get<boolean>('remindProposedApi', true);
    const verbose = config.get<boolean>('verbose', false) === true;
    const items = [
        {
            label: vs.l10n.t('Editor suggestions'),
            description: state(editorEnabled),
            detail: vs.l10n.t('Applies to all trusted local projects across restarts.'),
            run: () => vs.commands.executeCommand('cursorTab.toggle')
        },
        {
            label: vs.l10n.t('Terminal suggestions'),
            description: state(terminal),
            detail: hasApi(context, 'terminalCompletionProvider')
                ? vs.l10n.t('Send the current command line to Cursor in trusted local windows.')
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
            detail: vs.l10n.t('Prompt at startup when optional permissions are missing.'),
            run: () => config.update('remindProposedApi', !remind, vs.ConfigurationTarget.Global)
        },
        {
            label: vs.l10n.t('Debug logging'),
            description: state(verbose),
            detail: vs.l10n.t('Show timing, response counts and outcomes in Output without file or command contents.'),
            run: async () => {
                await config.update('verbose', !verbose, vs.ConfigurationTarget.Global);
                if (!verbose) await vs.commands.executeCommand('cursorTab.showLog');
            }
        }
    ];
    const choice = await vs.window.showQuickPick(items, {
        title: vs.l10n.t('Cursor Tab Options'),
        placeHolder: vs.l10n.t('Select an option to toggle it'),
        matchOnDetail: true
    });
    await choice?.run();
}
