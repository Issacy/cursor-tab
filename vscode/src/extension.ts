import * as vs from 'vscode';
import { hasApi, registerProposals } from './proposals';
import { registerTerminal } from './terminal';
import { showOptions } from './options';
import { login } from './auth';
import { Edit, predict, TabDenied } from './transport';

const secret = 'cursorTab.accessToken';
const maxChars = 100_000;
type Pending = {
    editor: vs.TextEditor;
    version: number;
    queue: Edit[];
    inline: boolean;
    acceptedEnd?: number;
};

export function activate(context: vs.ExtensionContext) {
    const { window, workspace, commands } = vs;
    const status = window.createStatusBarItem(vs.StatusBarAlignment.Right, 15);
    status.name = 'Cursor Tab';
    const decoration = window.createTextEditorDecorationType({
        backgroundColor: new vs.ThemeColor('diffEditor.removedTextBackground'),
        after: { color: new vs.ThemeColor('editorGhostText.foreground'), margin: '0 0 0 1em' }
    });
    let enabledFolder: string | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let active: AbortController | undefined;
    let signingIn: AbortController | undefined;
    let pending: Pending | undefined;
    let blocked = false;
    registerProposals(context);
    const terminal = registerTerminal(context, secret, accessDenied);

    function accessDenied() {
        enabledFolder = undefined;
        terminal.pause();
        clear(true);
        blocked = true;
        update(vs.l10n.t('Access denied'));
        void window.showErrorMessage(vs.l10n.t('Cursor Tab: Session expired or Tab access denied. Suggestions paused. Sign in again or check account access.'));
    }

    function update(message = enabledFolder ? vs.l10n.t('On') : vs.l10n.t('Off')) {
        status.text = '$(cursor-tab-mark) ' + message;
        status.accessibilityInformation = { label: 'Cursor Tab, ' + message };
        status.tooltip = 'Cursor Tab · ' + vs.l10n.t('Toggle suggestions for the current folder');
        status.command = 'cursorTab.toggle';
        status.show();
    }

    function clear(hideInline = false) {
        clearTimeout(timer);
        active?.abort();
        active = undefined;
        if (pending) {
            if (hideInline && pending.inline && pending.editor === window.activeTextEditor) {
                void commands.executeCommand('editor.action.inlineSuggest.hide');
            }
            pending.editor.setDecorations(decoration, []);
            pending = undefined;
        }
        void commands.executeCommand('setContext', 'cursorTab.pending', false);
        refreshInline();
        update();
    }

    function folder(editor?: vs.TextEditor) {
        if (!workspace.isTrusted || !editor || editor.document.uri.scheme !== 'file') return;
        return workspace.getWorkspaceFolder(editor.document.uri)?.uri.toString();
    }

    function eligible(editor: vs.TextEditor) {
        const doc = editor.document;
        if (!enabledFolder || folder(editor) !== enabledFolder || doc.isClosed ||
            editor.selections.length !== 1 || !editor.selection.isEmpty ||
            ['plaintext', 'log', 'dotenv'].includes(doc.languageId) ||
            doc.lineCount > maxChars || doc.getText().length > maxChars) return false;
        const path = doc.uri.path;
        return !/(^|\/)(\.git|\.ssh|\.aws|\.env(?:\..*)?|\.npmrc|\.netrc|id_rsa|id_ed25519|credentials)(\/|$)|\.(pem|key|pfx|p12|kdbx)$/i.test(path);
    }

    async function signIn() {
        if (signingIn) return;
        const controller = signingIn = new AbortController();
        try {
            await window.withProgress({
                location: vs.ProgressLocation.Notification, title: vs.l10n.t('Cursor Tab: Approve login in your browser'), cancellable: true
            }, async (_, cancel) => {
                const listener = cancel.onCancellationRequested(() => controller.abort());
                try {
                    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(180000)]);
                    const token = await login(url => vs.env.openExternal(vs.Uri.parse(url)), signal);
                    signal.throwIfAborted();
                    await context.secrets.store(secret, token);
                    if (controller.signal.aborted) await context.secrets.delete(secret);
                    if (!controller.signal.aborted) {
                        terminal.resume();
                        blocked = false;
                        update();
                        void window.showInformationMessage(vs.l10n.t('Cursor Tab: Signed in. Toggle suggestions in a trusted folder to try Tab access.'));
                    }
                } finally { listener.dispose(); }
            });
        } catch {
            if (!controller.signal.aborted) void window.showErrorMessage(vs.l10n.t('Cursor Tab: Browser sign-in failed or timed out.'));
        } finally { signingIn = undefined; }
    }

    async function toggle() {
        if (enabledFolder) {
            enabledFolder = undefined;
            clear(true);
            return;
        }
        const root = folder(window.activeTextEditor);
        if (!root) return window.showInformationMessage(vs.l10n.t('Open a file in a trusted local folder first.'));
        if (!await context.secrets.get(secret)) return signIn();
        const choice = await window.showWarningMessage(
            vs.l10n.t('Enable Cursor Tab for this session?'),
            { modal: true, detail: vs.l10n.t('Eligible files in {0} will send their full text, relative path, language and cursor position to Cursor as you type. Unsaved changes are included. Disable before editing secrets.', vs.Uri.parse(root).fsPath) },
            vs.l10n.t('Enable')
        );
        if (choice !== vs.l10n.t('Enable') || folder(window.activeTextEditor) !== root) return;
        blocked = false;
        enabledFolder = root;
        clear();
    }

    function present(editor: vs.TextEditor, queue: Edit[], acceptedEnd?: number) {
        const doc = editor.document;
        const edit = queue[0];
        if (!edit || !eligible(editor) || editor !== window.activeTextEditor) return;
        const inline = edit.start === edit.end && edit.start === doc.offsetAt(editor.selection.active);
        pending = { editor, version: doc.version, queue, inline, acceptedEnd };
        if (inline) {
            void commands.executeCommand('editor.action.inlineSuggest.trigger');
            return;
        }
        const range = new vs.Range(doc.positionAt(edit.start), doc.positionAt(edit.end));
        const atTarget = editor.selection.active.isEqual(range.start);
        const summary = edit.text.replace(/\r?\n/g, ' ↵ ');
        const hover = new vs.MarkdownString();
        hover.appendText(vs.l10n.t('Cursor Tab replacement') + '\n');
        if (edit.text) hover.appendCodeblock(edit.text, doc.languageId);
        else hover.appendText(vs.l10n.t('Delete highlighted text'));
        editor.setDecorations(decoration, [{
            range, hoverMessage: hover,
            renderOptions: { after: { contentText: edit.text ? '→ ' + summary.slice(0, 110) +
                (summary.length > 110 ? '…' : '') : vs.l10n.t('Delete') } }
        }]);
        void commands.executeCommand('setContext', 'cursorTab.pending', true);
        update(atTarget ? vs.l10n.t('Tab to apply') : vs.l10n.t('Tab → line {0}', range.start.line + 1));
    }

    async function accept() {
        const p = pending;
        if (!p || p.inline) return;
        const { editor, queue } = p;
        const doc = editor.document;
        if (window.activeTextEditor !== editor || doc.version !== p.version || !eligible(editor)) return clear();
        const edit = queue[0];
        const start = doc.positionAt(edit.start);
        if (!editor.selection.active.isEqual(start)) {
            editor.selection = new vs.Selection(start, start);
            editor.revealRange(new vs.Range(start, start), vs.TextEditorRevealType.InCenterIfOutsideViewport);
            update(vs.l10n.t('Tab to apply'));
            return;
        }
        const end = doc.positionAt(edit.end);
        try {
            if (!await editor.edit(b => b.replace(new vs.Range(start, end), edit.text))) clear();
        } catch { clear(); }
    }

    async function request(editor: vs.TextEditor, manual = false) {
        if (editor !== window.activeTextEditor || !eligible(editor)) {
            if (manual) void window.showInformationMessage(vs.l10n.t('Cursor Tab: Enable suggestions and select a supported local code file.'));
            return;
        }
        clear();
        const controller = active = new AbortController();
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]);
        const doc = editor.document, version = doc.version, pos = editor.selection.active;
        update(vs.l10n.t('Predicting…'));
        try {
            const token = await context.secrets.get(secret);
            if (!token) throw new TabDenied();
            if (active !== controller) return;
            if (doc.version !== version || editor !== window.activeTextEditor ||
                !editor.selection.active.isEqual(pos) || !eligible(editor)) return clear(true);
            const queue = await predict({
                path: workspace.asRelativePath(doc.uri, false).replace(/\\/g, '/'),
                language: doc.languageId, text: doc.getText(), line: pos.line, column: pos.character,
                offset: doc.offsetAt(pos)
            }, token, signal);
            if (active !== controller || doc.version !== version || !editor.selection.active.isEqual(pos)) return;
            active = undefined;
            update();
            if (queue.length) present(editor, queue);
            else if (manual) void window.showInformationMessage(vs.l10n.t('Cursor Tab: No edit suggested.'));
        } catch (error) {
            if (active !== controller) return;
            active = undefined;
            if (error instanceof TabDenied) {
                accessDenied();
            } else {
                update(vs.l10n.t('Request failed'));
                if (manual) void window.showWarningMessage(vs.l10n.t('Cursor Tab: Connection failed, timed out, or received an unsupported response.'));
            }
        }
    }

    function changed(event: vs.TextDocumentChangeEvent) {
        const editor = window.activeTextEditor;
        if (!editor || editor.document !== event.document || !event.contentChanges.length) return;
        const p = pending;
        const [change] = event.contentChanges;
        clear();
        if (!enabledFolder || event.reason || event.contentChanges.length !== 1) return;
        const edit = p?.queue[0];
        if (p && edit && p.editor === editor && event.document.version === p.version + 1 &&
            change.rangeOffset === edit.start && change.rangeLength === edit.end - edit.start &&
            change.text === edit.text && p.queue.length > 1) {
            const version = event.document.version;
            timer = setTimeout(() => {
                if (version === event.document.version) {
                    present(editor, p.queue.slice(1), edit.start + edit.text.length);
                }
            }, 0);
        } else {
            timer = setTimeout(() => void request(editor), 350);
        }
    }

    const inlineProvider: vs.InlineCompletionItemProvider = {
        provideInlineCompletionItems(doc, pos) {
            const p = pending;
            if (!p?.inline || p.editor !== window.activeTextEditor || doc !== p.editor.document ||
                doc.version !== p.version || doc.offsetAt(pos) !== p.queue[0].start) return [];
            return [new vs.InlineCompletionItem(p.queue[0].text, new vs.Range(pos, pos))];
        }
    };
    type RegisterInline = (selector: vs.DocumentSelector, provider: vs.InlineCompletionItemProvider,
        metadata: { groupId: string; displayName: string; excludes: string[] }) => vs.Disposable;
    let inline: vs.Disposable | undefined;
    let excludedFolder: string | undefined;
    let canExclude = hasApi(context, 'inlineCompletionsAdditions');

    function refreshInline() {
        const root = enabledFolder && canExclude && workspace.getConfiguration('cursorTab').get('excludeCopilot', true)
            ? enabledFolder : undefined;
        if (inline && root === excludedFolder) return;
        inline?.dispose();
        excludedFolder = root;
        if (root) {
            try {
                const register = vs.languages.registerInlineCompletionItemProvider as RegisterInline;
                inline = register({ scheme: 'file', pattern: new vs.RelativePattern(vs.Uri.parse(root), '**/*') },
                    inlineProvider, { groupId: 'issacy.cursor-tab', displayName: 'Cursor Tab',
                        excludes: ['completions', 'nes', 'github.copilot'] });
                return;
            } catch {
                canExclude = false;
                excludedFolder = undefined;
                void window.showWarningMessage(vs.l10n.t('Cursor Tab: Copilot exclusion unavailable. Using standard inline suggestions.'));
            }
        }
        inline = vs.languages.registerInlineCompletionItemProvider({ scheme: 'file' }, inlineProvider);
    }

    refreshInline();
    context.subscriptions.push(status, decoration,
        { dispose() { inline?.dispose(); } },
        workspace.onDidChangeConfiguration(event => {
            if (event.affectsConfiguration('cursorTab.excludeCopilot')) refreshInline();
        }),
        commands.registerCommand('cursorTab.options', () => showOptions(context, !!enabledFolder)),
        commands.registerCommand('cursorTab.signIn', signIn),
        commands.registerCommand('cursorTab.signOut', async () => {
            signingIn?.abort();
            terminal.pause();
            enabledFolder = undefined;
            clear(true);
            await context.secrets.delete(secret);
            void window.showInformationMessage(vs.l10n.t('Cursor Tab: Local session removed.'));
        }),
        commands.registerCommand('cursorTab.toggle', toggle),
        commands.registerCommand('cursorTab.suggest', () => window.activeTextEditor && request(window.activeTextEditor, true)),
        commands.registerCommand('cursorTab.accept', accept),
        commands.registerCommand('cursorTab.dismiss', () => clear(true)),
        workspace.onDidChangeWorkspaceFolders(event => {
            if (event.removed.some(root => root.uri.toString() === enabledFolder)) {
                enabledFolder = undefined;
                clear(true);
            }
        }),
        workspace.onDidChangeTextDocument(changed),
        window.onDidChangeActiveTextEditor(() => { clear(); if (blocked) update(vs.l10n.t('Access denied')); }),
        window.onDidChangeTextEditorSelection(e => {
            if (e.textEditor !== window.activeTextEditor) return;
            if (active) clear();
            if (!pending) return;
            const at = e.textEditor.document.offsetAt(e.textEditor.selection.active);
            // The selection event for an accepted edit can arrive after its successor is displayed.
            const expected = pending.acceptedEnd;
            pending.acceptedEnd = undefined;
            if ((at !== pending.queue[0].start && at !== expected) || !eligible(e.textEditor)) clear();
        }),
        { dispose() { clearTimeout(timer); active?.abort(); signingIn?.abort(); } }
    );
    update();
}
