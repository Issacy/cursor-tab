import { writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import * as vs from 'vscode';
import { ElevationCancelled, ProductChanged, ProductPathError, StagingChanged } from './elevation';
import { grant, inspectProduct, proposals } from './product';

export function hasApi(context: vs.ExtensionContext, name: typeof proposals[number]) {
    const enabled = context.extension.packageJSON.enabledApiProposals;
    return Array.isArray(enabled) && enabled.includes(name);
}

async function promptForRestart(backup?: string) {
    const quit = { title: vs.l10n.t('Quit VS Code') };
    const later = { title: vs.l10n.t('Later'), isCloseAffordance: true };
    const choice = await vs.window.showInformationMessage(
        vs.l10n.t('Cursor Tab: Fully restart VS Code to activate Proposed API access.'),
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

function failureReason(error: unknown) {
    if (error instanceof SyntaxError) return vs.l10n.t('Invalid product.json syntax');
    if (error instanceof ProductPathError) return vs.l10n.t('The file or directory is missing, linked or unsupported');
    if (error instanceof StagingChanged) return vs.l10n.t('The temporary update failed verification');
    if (error instanceof ProductChanged) return vs.l10n.t('VS Code changed during the update. Please retry');
    return error instanceof Error ? error.message : String(error);
}

async function claimReminder(context: vs.ExtensionContext) {
    // Desktop log paths share <launch>/windowN/exthost/<extension> across window reloads.
    // An exclusive marker in the launch directory is rotated with VS Code's logs.
    const host = dirname(context.logUri.fsPath);
    const window = dirname(host);
    if (!/^exthost\d*$/i.test(basename(host)) || !/^window\d+$/i.test(basename(window))) return false;
    try {
        await writeFile(join(dirname(window), 'issacy.cursor-tab.proposed-api'), '', { flag: 'wx' });
        return true;
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') console.warn('Cursor Tab: Could not claim Proposed API reminder', error);
        return false;
    }
}

export function registerProposals(context: vs.ExtensionContext) {
    const missing = proposals.filter(name => !hasApi(context, name));
    const settings = () => vs.workspace.getConfiguration('cursorTab');
    let prompting = false;
    async function prompt(manual: boolean) {
        if (prompting) return;
        if (!missing.length) {
            if (manual) void vs.window.showInformationMessage(vs.l10n.t('Cursor Tab: Both Proposed API permissions are enabled.'));
            return;
        }
        prompting = true;
        try {
            if (!manual && !await claimReminder(context)) return;
            const plan = await inspectProduct(vs.env.appRoot);
            if (plan.configured) {
                await promptForRestart();
                return;
            }
            const result = await vs.window.showWarningMessage(vs.l10n.t('Enable Proposed API access for Cursor Tab?'), {
                modal: true,
                detail: vs.l10n.t('Enable native edit previews, Copilot exclusion and optional terminal suggestions. Terminal input sharing stays off until you opt in. Editor suggestions work without Proposed API access.\n\nEnable will back up and update only the Cursor Tab entry in {0}. A full VS Code restart is required.\n\nMissing: {1}', plan.path, missing.join(', ')) +
                    (process.platform === 'win32' ? '\n\n' + vs.l10n.t('Windows may ask for administrator approval to update this file. VS Code will keep its current permissions.') : '')
            }, vs.l10n.t('Enable'), vs.l10n.t('Later'), vs.l10n.t("Don't Ask Again"));
            if (result === vs.l10n.t("Don't Ask Again")) {
                await settings().update('remindProposedApi', false, vs.ConfigurationTarget.Global);
            } else if (result === vs.l10n.t('Enable')) {
                const backup = await grant(plan, context.globalStorageUri.fsPath);
                await promptForRestart(backup);
            }
        } catch (error) {
            if (error instanceof ElevationCancelled) {
                void vs.window.showInformationMessage(vs.l10n.t('Cursor Tab: Administrator approval was cancelled. You can enable Proposed API access later.'));
                return;
            }
            void vs.window.showWarningMessage(vs.l10n.t('Cursor Tab: Could not verify or update VS Code. {0}. You can fully quit VS Code and launch it with code --enable-proposed-api=issacy.cursor-tab.', failureReason(error)));
        } finally {
            prompting = false;
        }
    }
    context.subscriptions.push(vs.commands.registerCommand('cursorTab.enableProposedApi', () => prompt(true)));
    if (!missing.length || !settings().get('remindProposedApi', true)) return;
    if (vs.window.state.focused) {
        void prompt(false);
    } else {
        const listener = vs.window.onDidChangeWindowState(state => {
            if (!state.focused) return;
            listener.dispose();
            if (settings().get('remindProposedApi', true)) return prompt(false);
        });
        context.subscriptions.push(listener);
    }
}
