import * as vs from 'vscode';
import { grant, inspectProduct, proposals } from './product';

export function hasApi(context: vs.ExtensionContext, name: typeof proposals[number]) {
    const enabled = context.extension.packageJSON.enabledApiProposals;
    return Array.isArray(enabled) && enabled.includes(name);
}

async function promptForRestart(backup?: string) {
    const quit = { title: 'Quit VS Code' };
    const later = { title: 'Later', isCloseAffordance: true };
    const choice = await vs.window.showInformationMessage(
        'Cursor Tab: Completely quit all VS Code windows to activate the proposed APIs.',
        {
            modal: true,
            detail: 'The configuration is saved. Choose Quit VS Code to close all windows, then start VS Code again. ' +
                'Reload Window is not enough.' + (backup ? '\n\nBackup: ' + backup : '')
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
    await vs.window.showInformationMessage('Cursor Tab: Please quit all VS Code windows manually and start VS Code again.');
}

export function registerProposals(context: vs.ExtensionContext) {
    const missing = proposals.filter(name => !hasApi(context, name));
    const settings = () => vs.workspace.getConfiguration('cursorTab');
    let prompting = false;
    async function prompt(manual: boolean) {
        if (prompting) return;
        if (!missing.length) {
            if (manual) void vs.window.showInformationMessage('Cursor Tab: Both proposed APIs are enabled.');
            return;
        }
        prompting = true;
        try {
            const plan = await inspectProduct(vs.env.appRoot);
            if (plan.configured) {
                await promptForRestart();
                return;
            }
            const result = await vs.window.showWarningMessage('Enable proposed APIs for Cursor Tab?', {
                modal: true,
                detail: 'Enable Copilot exclusion and optional terminal suggestions. Terminal input sharing stays off until you opt in. Editor suggestions work without these APIs.\n\n' +
                    'Enable will back up and update only the Cursor Tab entry in ' + plan.path +
                    '. A full VS Code restart is required.\n\nMissing: ' + missing.join(', ')
            }, 'Enable', 'Later', "Don't Ask Again");
            if (result === "Don't Ask Again") {
                await settings().update('remindProposedApi', false, vs.ConfigurationTarget.Global);
            } else if (result === 'Enable') {
                const backup = await grant(plan, context.globalStorageUri.fsPath);
                await promptForRestart(backup);
            }
        } catch {
            void vs.window.showWarningMessage('Cursor Tab: Could not verify or update this installation. ' +
                'You can fully quit VS Code and launch it with --enable-proposed-api=issacy.cursor-tab instead.');
        } finally {
            prompting = false;
        }
    }
    context.subscriptions.push(vs.commands.registerCommand('cursorTab.enableProposedApi', () => prompt(true)));
    if (missing.length && settings().get('remindProposedApi', true)) void prompt(false);
}
