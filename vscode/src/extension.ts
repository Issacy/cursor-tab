import { Connections } from './connections';
import { registerLogging, type Trace } from './logging';
import * as vs from 'vscode';
import { hasApi, registerProposals } from './proposals';
import { registerTerminal } from './terminal';
import { showOptions } from './options';
import { login } from './auth';
import { Edit, HttpFailure, InvalidResponse, predict, TabDenied } from './transport';

const secret = 'cursorTab.accessToken';
const maxChars = 100_000;
type Batch = {
    controller: AbortController;
    editor: vs.TextEditor;
    version: number;
    anchor: number;
    queue: Edit[];
    trace?: Trace;
    accepted: number;
    advancing: boolean;
    done: boolean;
    first?: 'inline' | 'next-edit';
};
type Pending = {
    editor: vs.TextEditor;
    version: number;
    queue: Edit[];
    inline: boolean;
    trace?: Trace;
};

export function activate(context: vs.ExtensionContext) {
    const { window, workspace, commands } = vs;
    const status = window.createStatusBarItem(vs.StatusBarAlignment.Right, 15);
    status.name = 'Cursor Tab';
    const decoration = window.createTextEditorDecorationType({
        backgroundColor: new vs.ThemeColor('diffEditor.removedTextBackground'),
        after: { color: new vs.ThemeColor('editorGhostText.foreground'), margin: '0 0 0 1em' }
    });
    const log = registerLogging(context);
    const config = () => workspace.getConfiguration('cursorTab');
    let session = new AbortController();
    const editorEnabled = () => !session.signal.aborted && config().get<boolean>('editor.enabled', false) === true;
    const setEnabled = (value: boolean) => config().update('editor.enabled', value, vs.ConfigurationTarget.Global);
    let timer: ReturnType<typeof setTimeout> | undefined;
    let active: Batch | undefined;
    let signingIn: AbortController | undefined;
    let pending: Pending | undefined;
    let blocked = false;
    registerProposals(context);
    const connections = new Connections();
    context.subscriptions.push(connections);
    const terminal = registerTerminal(context, secret, accessDenied, log, () => session.signal, connections);

    function accessDenied() {
        terminal.pause();
        connections.reset();
        blocked = true;
        clear(true);
        void window.showErrorMessage(vs.l10n.t('Cursor Tab: Session expired or Tab access denied. Suggestions paused. Sign in again or check account access.'));
    }

    function update(message?: string) {
        message ??= blocked ? vs.l10n.t('Access denied')
            : editorEnabled() && !vs.env.remoteName ? vs.l10n.t('On') : vs.l10n.t('Off');
        status.text = '$(cursor-tab-mark) ' + message;
        status.accessibilityInformation = { label: 'Cursor Tab, ' + message };
        status.tooltip = 'Cursor Tab · ' + vs.l10n.t('Toggle editor suggestions for all trusted local projects');
        status.command = 'cursorTab.toggle';
        status.show();
    }

    function clear(hideInline = false, cause = 'reset') {
        clearTimeout(timer);
        active?.controller.abort(cause);
        active = undefined;
        void commands.executeCommand('setContext', 'cursorTab.streaming', false);
        clearPreview(hideInline);
    }

    function clearPreview(hideInline: boolean) {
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
        if (!workspace.isTrusted || vs.env.remoteName || !editor || editor.document.uri.scheme !== 'file') return;
        return workspace.getWorkspaceFolder(editor.document.uri)?.uri.toString();
    }

    function skipReason(editor: vs.TextEditor) {
        const doc = editor.document;
        if (!editorEnabled() || blocked) return 'disabled';
        if (!folder(editor)) return 'outside-project';
        if (doc.isClosed) return 'inactive';
        if (editor.selections.length !== 1 || !editor.selection.isEmpty) return 'selection';
        if (['plaintext', 'log', 'dotenv'].includes(doc.languageId)) return 'language';
        if (doc.lineCount > maxChars || doc.getText().length > maxChars) return 'size';
        const path = doc.uri.path;
        if (/(^|\/)(\.git|\.ssh|\.aws|\.env(?:\..*)?|\.npmrc|\.netrc|id_rsa|id_ed25519|credentials)(\/|$)|\.(pem|key|pfx|p12|kdbx)$/i.test(path)) return 'protected-file';
    }

    function eligible(editor: vs.TextEditor) {
        return !skipReason(editor);
    }

    async function signIn() {
        if (signingIn || session.signal.aborted) return;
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
                        connections.reset();
                        terminal.resume();
                        blocked = false;
                        clear();
                        void window.showInformationMessage(vs.l10n.t('Cursor Tab: Signed in.'));
                    }
                } finally { listener.dispose(); }
            });
        } catch {
            if (!controller.signal.aborted) void window.showErrorMessage(vs.l10n.t('Cursor Tab: Browser sign-in failed or timed out.'));
        } finally { signingIn = undefined; }
    }

    async function toggle() {
        const signal = session.signal;
        if (signal.aborted) return;
        if (editorEnabled()) {
            await setEnabled(false);
            return;
        }
        if (!workspace.isTrusted || vs.env.remoteName) {
            return window.showInformationMessage(vs.l10n.t('Cursor Tab: Open a trusted local window first.'));
        }
        const signedIn = !!await context.secrets.get(secret);
        if (signal.aborted) return;
        if (!signedIn) return signIn();
        const choice = await window.showWarningMessage(
            vs.l10n.t('Enable Cursor Tab for all trusted local projects?'),
            { modal: true, detail: vs.l10n.t('Cursor receives full file text including unsaved changes, relative paths, language and cursor position as you edit. This stays on across restarts. Turn it off before editing secrets.') },
            vs.l10n.t('Enable')
        );
        if (!signal.aborted && choice === vs.l10n.t('Enable')) await setEnabled(true);
    }

    function showNext(batch: Batch) {
        if (active !== batch || pending || batch.advancing) return;
        const { editor, queue, trace } = batch;
        if (editor !== window.activeTextEditor || editor.document.version !== batch.version ||
            editor.document.offsetAt(editor.selection.active) !== batch.anchor || !eligible(editor)) {
            return clear(true, 'editor-changed');
        }
        if (queue.length) {
            if (batch.accepted) trace?.event('next-queued');
            batch.first ??= queue[0].start === batch.anchor && queue[0].end === batch.anchor ? 'inline' : 'next-edit';
            update();
            present(editor, queue, trace);
        } else if (batch.done) {
            active = undefined;
            update();
            if (batch.accepted) timer = setTimeout(() => void request(editor), 350);
        }
    }

    function present(editor: vs.TextEditor, queue: Edit[], trace?: Trace) {
        const doc = editor.document;
        const edit = queue[0];
        if (!edit || !eligible(editor) || editor !== window.activeTextEditor) return;
        const inline = edit.start === edit.end && edit.start === doc.offsetAt(editor.selection.active);
        pending = { editor, version: doc.version, queue, inline, trace };
        trace?.presented();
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
            p.trace?.event('jump');
            if (active) active.anchor = edit.start;
            editor.selection = new vs.Selection(start, start);
            editor.revealRange(new vs.Range(start, start), vs.TextEditorRevealType.InCenterIfOutsideViewport);
            update(vs.l10n.t('Tab to apply'));
            return;
        }
        const end = doc.positionAt(edit.end);
        try {
            if (!await editor.edit(b => b.replace(new vs.Range(start, end), edit.text)) && pending === p) clear();
        } catch { if (pending === p) clear(); }
    }

    async function request(editor: vs.TextEditor, manual = false) {
        const trace = log.begin(manual ? 'manual' : 'auto');
        const reason = editor !== window.activeTextEditor ? 'inactive' : skipReason(editor);
        if (reason) {
            trace?.finish(reason);
            if (manual) void window.showInformationMessage(vs.l10n.t('Cursor Tab: Enable suggestions and select a supported local code file.'));
            return;
        }
        clear(false, 'superseded');
        const controller = new AbortController();
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]);
        const doc = editor.document, version = doc.version, pos = editor.selection.active;
        const batch: Batch = { controller, editor, version, anchor: doc.offsetAt(pos), queue: [],
            trace, accepted: 0, advancing: false, done: false };
        active = batch;
        update(vs.l10n.t('Predicting…'));
        try {
            const token = await context.secrets.get(secret);
            if (active !== batch) return trace?.failure(signal, false);
            if (!token) throw new TabDenied();
            if (doc.version !== version || editor !== window.activeTextEditor ||
                !editor.selection.active.isEqual(pos) || !eligible(editor)) {
                trace?.finish('stale');
                return clear(true);
            }
            let delivered = 0;
            const edits = await predict(connections, {
                path: workspace.asRelativePath(doc.uri, false).replace(/\\/g, '/'),
                language: doc.languageId, text: doc.getText(), line: pos.line, column: pos.character,
                offset: batch.anchor
            }, token, signal, trace, {
                append(edit) {
                    if (active !== batch || signal.aborted) return;
                    if (!delivered) void commands.executeCommand('setContext', 'cursorTab.streaming', true);
                    delivered++;
                    batch.queue.push(edit);
                    showNext(batch);
                },
                retract() {
                    if (active !== batch) return;
                    batch.queue.length = 0;
                    clearPreview(true);
                }
            });
            if (active !== batch) return trace?.failure(signal, false);
            batch.done = true;
            if (delivered) void commands.executeCommand('setContext', 'cursorTab.streaming', false);
            batch.queue.push(...edits.slice(delivered));
            showNext(batch);
            if (edits.length) trace?.finish(batch.first ?? 'stale');
            else trace?.empty();
            if (!edits.length && manual) void window.showInformationMessage(vs.l10n.t('Cursor Tab: No edit suggested.'));
        } catch (error) {
            trace?.failure(signal, error instanceof TabDenied);
            if (active !== batch) return;
            clear(true);
            if (error instanceof TabDenied) {
                accessDenied();
            } else {
                update(vs.l10n.t('Request failed'));
                if (manual) {
                    const message = signal.reason?.name === 'TimeoutError'
                        ? vs.l10n.t('Cursor Tab: Request timed out after 10 seconds.')
                        : error instanceof HttpFailure
                        ? vs.l10n.t('Cursor Tab: Request failed (HTTP {0}).', error.status)
                        : error instanceof InvalidResponse
                        ? error.stage === 'plan'
                            ? vs.l10n.t('Cursor Tab: Suggested edits do not match the document.')
                            : vs.l10n.t('Cursor Tab: Invalid response format.')
                        : vs.l10n.t('Cursor Tab: Request failed. Check the connection.');
                    void window.showWarningMessage(message);
                }
            }
        }
    }

    function changed(event: vs.TextDocumentChangeEvent) {
        const editor = window.activeTextEditor;
        if (!editor || editor.document !== event.document || !event.contentChanges.length) return;
        const p = pending;
        const [change] = event.contentChanges;
        const batch = active;
        const edit = p?.queue[0];
        if (batch && p && edit && !event.reason && event.contentChanges.length === 1 &&
            p.editor === editor && event.document.version === p.version + 1 &&
            change.rangeOffset === edit.start && change.rangeLength === edit.end - edit.start &&
            change.text === edit.text) {
            p.trace?.event('edit-matched');
            batch.queue.shift();
            batch.accepted++;
            batch.version = event.document.version;
            batch.anchor = edit.start + edit.text.length;
            batch.advancing = true;
            clearPreview(false);
            // Let VS Code settle the caret before presenting the next rebased edit.
            timer = setTimeout(() => {
                batch.advancing = false;
                showNext(batch);
            }, 0);
            return;
        }
        clear(false, 'document-changed');
        if (!editorEnabled() || blocked) return;
        if (event.reason || event.contentChanges.length !== 1) {
            log.begin('auto')?.finish(event.reason ? 'undo-redo' : 'multi-change');
            return;
        }
        timer = setTimeout(() => void request(editor), 350);
    }

    const inlineTraces = new WeakMap<vs.InlineCompletionItem, Trace>();
    const inlineProvider: vs.InlineCompletionItemProvider = {
        ...(hasApi(context, 'inlineCompletionsAdditions') ? {
            handleDidShowCompletionItem(item: vs.InlineCompletionItem) {
                inlineTraces.get(item)?.event('inline-shown');
            }
        } : {}),
        provideInlineCompletionItems(doc, pos) {
            const p = pending;
            if (!p?.inline || p.editor !== window.activeTextEditor || doc !== p.editor.document ||
                doc.version !== p.version || doc.offsetAt(pos) !== p.queue[0].start) return [];
            p.trace?.event('inline-provided');
            const item = new vs.InlineCompletionItem(p.queue[0].text, new vs.Range(pos, pos));
            if (p.trace) inlineTraces.set(item, p.trace);
            return [item];
        }
    };
    type RegisterInline = (selector: vs.DocumentSelector, provider: vs.InlineCompletionItemProvider,
        metadata: { groupId: string; displayName: string; excludes: string[] }) => vs.Disposable;
    let inline: vs.Disposable | undefined;
    let excludedFolder: string | undefined;
    let canExclude = hasApi(context, 'inlineCompletionsAdditions');

    function refreshInline() {
        const root = editorEnabled() && !blocked && canExclude && config().get('excludeCopilot', true)
            ? folder(window.activeTextEditor) : undefined;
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
            if (event.affectsConfiguration('cursorTab.editor.enabled')) {
                if (!editorEnabled()) blocked = false;
                clear(true, 'settings-changed');
            } else if (event.affectsConfiguration('cursorTab.excludeCopilot')) refreshInline();
        }),
        commands.registerCommand('cursorTab.options', () => showOptions(context, log)),
        commands.registerCommand('cursorTab.signIn', signIn),
        commands.registerCommand('cursorTab.signOut', async () => {
            if (session.signal.aborted) return;
            session.abort();
            signingIn?.abort();
            terminal.pause();
            connections.reset();
            clear(true, 'sign-out');
            const results = await Promise.allSettled([setEnabled(false), context.secrets.delete(secret)]);
            session = new AbortController();
            blocked = editorEnabled();
            clear(true);
            for (const result of results) if (result.status === 'rejected') throw result.reason;
            void window.showInformationMessage(vs.l10n.t('Cursor Tab: Local session removed.'));
        }),
        commands.registerCommand('cursorTab.toggle', toggle),
        commands.registerCommand('cursorTab.suggest', () => window.activeTextEditor && request(window.activeTextEditor, true)),
        commands.registerCommand('cursorTab.accept', accept),
        commands.registerCommand('cursorTab.dismiss', () => clear(true, 'dismissed')),
        workspace.onDidChangeWorkspaceFolders(() => clear(true)),
        workspace.onDidChangeTextDocument(changed),
        window.onDidChangeActiveTextEditor(() => clear(false, 'editor-changed')),
        window.onDidChangeTextEditorSelection(e => {
            if (e.textEditor !== window.activeTextEditor) return;
            if (!active) return;
            const editor = e.textEditor;
            if (editor !== active.editor || !eligible(editor) ||
                editor.document.offsetAt(editor.selection.active) !== active.anchor) clear(true, 'selection-changed');
        }),
        { dispose() { clearTimeout(timer); active?.controller.abort(); active = undefined; signingIn?.abort(); } }
    );
    update();
}
