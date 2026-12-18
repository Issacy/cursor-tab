import * as vs from 'vscode';
import { grant, inspectProduct, proposals } from './product';

export function hasApi(context: vs.ExtensionContext, name: typeof proposals[number]) {
    const enabled = context.extension.packageJSON.enabledApiProposals;
    return Array.isArray(enabled) && enabled.includes(name);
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
            const restart = 'Cursor Tab: Completely quit all VS Code windows and start VS Code again. Reload Window is not enough.';
            if (plan.configured) {
                void vs.window.showInformationMessage(restart);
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
                void vs.window.showInformationMessage(restart + ' Backup: ' + backup);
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
