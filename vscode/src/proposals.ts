import * as vs from 'vscode';
import { grant, inspectProduct, proposals } from './product';

export function hasApi(context: vs.ExtensionContext, name: typeof proposals[number]) {
    const enabled = context.extension.packageJSON.enabledApiProposals;
    return Array.isArray(enabled) && enabled.includes(name);
}

async function promptForRestart(backup?: string) {
    const quit = { title: vs.l10n.t('Quit VS Code') };
    const later = { title: vs.l10n.t('Later'), isCloseAffordance: true };
    const choice = await vs.window.showInformationMessage(
        vs.l10n.t('Cursor Tab: Completely quit all VS Code windows to activate the proposed APIs.'),
        {
            modal: true,
            detail: vs.l10n.t('The configuration is saved. Choose Quit VS Code to close all windows, then start VS Code again. Reload Window is not enough.') +
                (backup ? '\n\n' + vs.l10n.t('Backup: {0}', backup) : '')
        }, quit, later
    );
    if (choice !== quit) return;
    const command = 'workbench.action.quit';
    try {
        if ((await vs.commands.getCommands(true)).includes(command)) {
            await vs.commands.executeCommand(command);
            return;
        }
    } catch {
        // Some VS Code builds do not expose the internal quit command.
    }
    await vs.window.showInformationMessage(vs.l10n.t('Cursor Tab: Please quit all VS Code windows manually and start VS Code again.'));
}

export function registerProposals(context: vs.ExtensionContext) {
    const missing = proposals.filter(name => !hasApi(context, name));
    const settings = () => vs.workspace.getConfiguration('cursorTab');
    let prompting = false;
    async function prompt(manual: boolean) {
        if (prompting) return;
        if (!missing.length) {
            if (manual) void vs.window.showInformationMessage(vs.l10n.t('Cursor Tab: Both proposed APIs are enabled.'));
            return;
        }
        prompting = true;
        try {
            const plan = await inspectProduct(vs.env.appRoot);
            if (plan.configured) {
                await promptForRestart();
                return;
            }
            const result = await vs.window.showWarningMessage(vs.l10n.t('Enable proposed APIs for Cursor Tab?'), {
                modal: true,
                detail: vs.l10n.t('Enable native edit previews, Copilot exclusion and optional terminal suggestions. Terminal input sharing stays off until you opt in. Editor suggestions work without these APIs.\n\nEnable will back up and update only the Cursor Tab entry in {0}. A full VS Code restart is required.\n\nMissing: {1}', plan.path, missing.join(', '))
            }, vs.l10n.t('Enable'), vs.l10n.t('Later'), vs.l10n.t("Don't Ask Again"));
            if (result === vs.l10n.t("Don't Ask Again")) {
                await settings().update('remindProposedApi', false, vs.ConfigurationTarget.Global);
            } else if (result === vs.l10n.t('Enable')) {
                const backup = await grant(plan, context.globalStorageUri.fsPath);
                await promptForRestart(backup);
            }
        } catch {
            void vs.window.showWarningMessage(vs.l10n.t('Cursor Tab: Could not verify or update this installation. You can fully quit VS Code and launch it with --enable-proposed-api=issacy.cursor-tab instead.'));
        } finally {
            prompting = false;
        }
    }
    context.subscriptions.push(vs.commands.registerCommand('cursorTab.enableProposedApi', () => prompt(true)));
    if (missing.length && settings().get('remindProposedApi', true)) void prompt(false);
}
