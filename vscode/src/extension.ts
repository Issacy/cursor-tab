import { SuggestionCache } from './suggestionCache';
import { fileLimits } from './limits';
import { Minimatch } from 'minimatch';
import { createPreview } from './preview';
import { documentPath, resolveDestination, RejectedJumps, type Destination } from './navigation';
import { EditorContext, nearbyErrorKeys } from './context';
import { Connections } from './connections';
import { registerLogging, type CancelCause, type EditorOrigin, type InputTime, type Trace } from './logging';
import * as vs from 'vscode';
import { hasApi, registerProposals } from './proposals';
import { registerTerminal } from './terminal';
import { showOptions } from './options';
import { login } from './auth';
import { type CursorTarget, Edit, HttpFailure, InvalidResponse, predict, TabDenied } from './transport';

const secret = 'cursorTab.accessToken';
type Debounce = {
    inputAt?: InputTime;
    editor: vs.TextEditor;
    version: number;
    start: number;
    end: number;
    anchor?: number;
    awaitingCaret?: boolean;
};
type Batch = {
    sent?: boolean;
    typedPrefix?: string;
    target?: CursorTarget;
    paths?: string[];
    originalLine: number;
    originalLines: number;
    editLine?: number;
    lintUntil?: number;
    stopWarning?: () => void;
    jump?: { dest: Destination; hide(): void; opening?: boolean };
    early?: Batch;
    replacedStart?: number;
    settling?: { from: number; resume: () => void };
    controller: AbortController;
    editor: vs.TextEditor;
    version: number;
    anchor: number;
    queue: Edit[];
    trace?: Trace;
    accepted: number;
    done: boolean;
    first?: 'inline' | 'next-edit';
};
type Pending = {
    index: number;
    confirmed?: boolean;
    prefix?: string;
    armed?: boolean;
    hover?: boolean;
    shown?: vs.InlineCompletionItem;
    applying?: boolean;
    editor: vs.TextEditor;
    version: number;
    queue: Edit[];
    kind: 'ghost' | 'edit' | 'decoration';
    trace?: Trace;
};

export function activate(context: vs.ExtensionContext) {
    const { window, workspace, commands } = vs;
    const status = window.createStatusBarItem(vs.StatusBarAlignment.Right, 15);
    status.name = 'Cursor Tab';
    const preview = createPreview(context);
    const rejected = new RejectedJumps();
    let canUseInlineEdits = hasApi(context, 'inlineCompletionsAdditions');
    const log = registerLogging(context, () => ({
        auth: loginState, editor: editorEnabled(), inlineEdits: canUseInlineEdits,
        exclusion: exclusionTarget !== undefined, terminal
    }));
    const config = () => workspace.getConfiguration('cursorTab');
    let session = new AbortController();
    const editorEnabled = () => !session.signal.aborted && config().get<boolean>('editor.enabled', false) === true;
    const setEnabled = (value: boolean) => config().update('editor.enabled', value, vs.ConfigurationTarget.Global);
    let timer: ReturnType<typeof setTimeout> | undefined;
    let debounce: Debounce | undefined;
    const cache = new SuggestionCache<Batch>();
    let active: Batch | undefined;
    let lint: { batch: Batch; until: number; known: Set<string>; changed: boolean } | undefined;
    let signingIn: AbortController | undefined;
    let pending: Pending | undefined;
    let loginState: 'checking' | 'missing' | 'ready' | 'unavailable' | 'denied' = 'checking';
    let loginRevision = 0;
    const loginChanged = new vs.EventEmitter<void>();
    registerProposals(context);
    const connections = new Connections();
    context.subscriptions.push(connections);
    const terminal = registerTerminal(context, readToken, accessDenied, log, () => session.signal, connections);

    function loginIssue() {
        if (loginState === 'checking') return vs.l10n.t('Checking sign-in…');
        if (loginState === 'missing') return vs.l10n.t('Not signed in');
        if (loginState === 'unavailable') return vs.l10n.t('Sign-in unavailable');
        if (loginState === 'denied') return vs.l10n.t('Access denied');
    }

    function setLogin(state: typeof loginState) {
        const wasReady = loginState === 'ready';
        loginRevision++;
        loginState = state;
        editorContext.reset(true);
        if (wasReady) {
            // Invalidate any confirmation dialog opened for the previous account.
            if (!session.signal.aborted) {
                session.abort();
                session = new AbortController();
            }
            terminal.pause();
            connections.reset();
            clear(true, 'credentials-changed');
        } else {
            refreshInline();
            update();
        }
        if (state === 'ready') terminal.resume();
        loginChanged.fire();
    }

    // Cache only availability. A later login or logout supersedes any pending read.
    async function readToken() {
        if (loginState === 'denied') return;
        const revision = loginRevision;
        let token: string | undefined;
        try {
            token = await context.secrets.get(secret);
        } catch {
            if (revision === loginRevision) setLogin('unavailable');
            return;
        }
        if (revision !== loginRevision || session.signal.aborted) return;
        if (!token || loginState !== 'ready') setLogin(token ? 'ready' : 'missing');
        if (token && workspace.isTrusted && editorEnabled()) void editorContext.refresh(token);
        return token;
    }

    async function checkLogin() {
        setLogin('checking');
        await readToken();
    }

    function accessDenied() {
        setLogin('denied');
        void window.showErrorMessage(vs.l10n.t('Cursor Tab: Session expired or Tab access denied. Suggestions paused. Sign in again or check account access.'));
    }

    function update(message?: string) {
        const enabled = workspace.isTrusted && editorEnabled();
        const needsLogin = enabled && loginState === 'missing';
        message = enabled ? loginIssue() ?? message ?? vs.l10n.t('On') : vs.l10n.t('Off');
        status.text = '$(cursor-tab-mark) ' + message;
        status.accessibilityInformation = { label: 'Cursor Tab, ' + message };
        status.tooltip = 'Cursor Tab · ' + (needsLogin ? vs.l10n.t('Sign in via browser')
            : vs.l10n.t('Toggle editor suggestions in all trusted windows'));
        status.command = needsLogin ? 'cursorTab.signIn' : 'cursorTab.toggle';
        status.show();
    }

    const keys = new Map<string, boolean>();
    function setContext(key: 'active' | 'pending' | 'inline' | 'canTab' | 'nativeEdit', value: boolean) {
        if (keys.get(key) === value) return;
        keys.set(key, value);
        void commands.executeCommand('setContext', 'cursorTab.' + key, value);
    }
    let hiding: Thenable<unknown> | undefined;
    function triggerInline(p: Pending) {
        const trigger = () => {
            if (pending === p && p.version === p.editor.document.version) {
                p.trace?.event('inline-triggered', p.index);
                void commands.executeCommand('editor.action.inlineSuggest.trigger');
            }
        };
        if (hiding) void hiding.then(trigger, trigger);
        else trigger();
    }

    function cancelWait(wait: Debounce, cause: CancelCause) {
        if (wait.inputAt === undefined) return;
        const trace = log.begin('auto', undefined, wait.inputAt);
        if (!trace) return;
        trace.stage = 'debounce';
        trace.cancelled(cause);
    }

    function clear(hideInline = false, cause: CancelCause = 'reset', keepCache = false) {
        if (!keepCache) cache.clear(cause);
        lint = undefined;
        clearTimeout(timer);
        if (debounce) cancelWait(debounce, cause);
        if (active?.done && !pending && active.settling) active.trace?.event('cancelled', active.accepted, cause);
        debounce = undefined;
        if (active?.jump) {
            if (cause === 'dismissed' && !active.jump.opening) rejected.dismiss(active.jump.dest);
            if (!active.jump.opening) active.jump.hide();
            active.trace?.event('dismissed', active.accepted + 1, cause);
        }
        if (cause === 'workspace-changed' || cause === 'credentials-changed' || cause === 'sign-out' ||
            cause === 'settings-changed') rejected.clear();
        active?.stopWarning?.();
        active?.early?.controller.abort(cause);
        active?.controller.abort(cause);
        active = undefined;
        setContext('active', false);
        clearPreview(hideInline, cause);
    }

    function clearPreview(hideInline: boolean, cause?: CancelCause) {
        if (pending) {
            if (cause) pending.trace?.event('dismissed', pending.index, cause === 'dismissed' ? 'dismiss-command' : cause);
            if (hideInline && pending.kind !== 'decoration' && pending.editor === window.activeTextEditor) {
                const hide = hiding = commands.executeCommand('editor.action.inlineSuggest.hide');
                const release = () => { if (hiding === hide) hiding = undefined; };
                void hide?.then(release, release);
            }
            if (pending.hover) void commands.executeCommand('editor.action.hideHover');
            if (pending.kind === 'decoration') preview.clear(pending.editor);
            pending = undefined;
        }
        setContext('pending', false);
        setContext('nativeEdit', false);
        setContext('inline', false);
        setContext('canTab', false);
        refreshInline();
        update();
    }

    function readExclusions() {
        const value = config().get<unknown>('editor.excludeGlobs');
        const patterns: unknown[] = Array.isArray(value) ? value : config().inspect<string[]>('editor.excludeGlobs')?.defaultValue ?? [];
        return patterns.filter((pattern): pattern is string => typeof pattern === 'string' && !!pattern.trim())
            .map(pattern => new Minimatch(pattern.trim().replace(/\\/g, '/'), {
                platform: 'linux',
                dot: true, nocase: process.platform === 'win32', nonegate: true, nocomment: true
            }));
    }
    let exclusions = readExclusions();
    const editorContext = new EditorContext(doc => !documentSkipReason(doc, true), documentPath);

    function automaticSuggestionsEnabled(languageId: string) {
        const languages = config().get<Record<string, boolean>>('editor.enabledLanguages', {});
        return (languages[languageId] ?? languages['*']) !== false;
    }

    function editorDebounceMs() {
        const ms = config().get<number>('editor.debounceMs', 250);
        return Number.isInteger(ms) && ms >= 0 && ms <= 2_147_483_647 ? ms : 250;
    }

    function documentSkipReason(doc: vs.TextDocument, automatic = false) {
        if (!workspace.isTrusted) return 'untrusted';
        if (!editorEnabled()) return 'disabled';
        if (loginState !== 'ready') return loginState === 'missing' ? 'signed-out' : loginState;
        if (doc.isClosed) return 'inactive';
        if (automatic && !automaticSuggestionsEnabled(doc.languageId)) return 'language';
        if (exclusions.length && doc.uri.path) {
            const path = workspace.asRelativePath(doc.uri, false).replace(/\\/g, '/');
            if (exclusions.some(rule => rule.match(path))) return 'protected-file';
        }
        const { limit } = fileLimits();
        // Use the end offset to include line endings without copying the full buffer.
        if (doc.offsetAt(doc.lineAt(doc.lineCount - 1).range.end) > limit) return 'size';
    }

    function skipReason(editor: vs.TextEditor, automatic = false) {
        return documentSkipReason(editor.document, automatic) ??
            (editor.selections.length !== 1 || !editor.selection.isEmpty ? 'selection' : undefined);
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
                        setLogin('ready');
                        if (workspace.isTrusted && editorEnabled()) void editorContext.refresh(token);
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
        if (!workspace.isTrusted) {
            return window.showInformationMessage(vs.l10n.t('Cursor Tab: Open a trusted window first.'));
        }
        const signedIn = !!await readToken();
        if (signal.aborted) return;
        if (!signedIn) return signIn();
        const choice = await window.showWarningMessage(
            vs.l10n.t('Enable Cursor Tab in all trusted windows?'),
            { modal: true, detail: vs.l10n.t('Cursor receives the document text (large files use the configured context radius), including unsaved edits, file path (possibly absolute outside a workspace), language and cursor position. This includes standalone files and untitled documents. Requests may include recent edits (even deleted text), errors and visible snippets from other files. Turn this off before editing secrets.') },
            vs.l10n.t('Enable')
        );
        if (!signal.aborted && choice === vs.l10n.t('Enable')) await setEnabled(true);
    }

    function watchNavigation(batch: Batch) {
        const timer = setTimeout(() => {
            if (active !== batch) return;
            const message = window.activeTextEditor
                ? vs.l10n.t('Cursor Tab: Still waiting for the target file to open.')
                : vs.l10n.t('Cursor Tab: Still waiting for the target file. No active editor yet.');
            void window.showWarningMessage(message);
        }, 3000);
        batch.stopWarning = () => clearTimeout(timer);
        return batch.stopWarning;
    }

    async function offerJump(batch: Batch, target: CursorTarget) {
        const { editor, trace, accepted } = batch;
        const stop = watchNavigation(batch);
        const delta = accepted === 1 && batch.editLine !== undefined && target.lineNumberOneIndexed > batch.editLine + 1
            ? editor.document.lineCount - batch.originalLines : 0;
        const dest = await resolveDestination(editor.document, target, batch.controller.signal, batch.paths, delta)
            .catch(() => undefined).finally(stop);
        if (active !== batch) return;
        const nearby = dest?.document === editor.document && Math.abs(dest.position.line - editor.selection.active.line) <= 1;
        if (!dest || nearby || documentSkipReason(dest.document, true) || rejected.has(dest)) {
            trace?.event('jump-skipped', accepted + 1);
            return showNext(batch);
        }
        if (window.activeTextEditor !== editor || editor.document.version !== batch.version ||
            !atAnchor(batch) || !eligible(editor)) return clear(true, 'editor-changed');
        const canTab = editorContext.fusedCursorPrediction || !editor.document.lineAt(editor.selection.active.line).isEmptyOrWhitespace;
        const shortcut = canTab ? 'Tab' : process.platform === 'darwin' ? '⌘⌥]' : 'Ctrl+Alt+]';
        const label = vs.l10n.t('{0} → {1}', shortcut, dest.label);
        const hide = preview.jump(editor, dest, label);
        lint = undefined;
        batch.jump = { dest, hide };
        trace?.event('jump-ready', accepted + 1);
        setContext('pending', true);
        setContext('canTab', canTab);
        update(label);
        if (accepted && target.shouldRetriggerCpp && dest.visible) {
            void request(dest.visible, 'jump', trace, undefined, { early: { owner: batch, position: dest.position } });
        }
    }

    async function acceptJump(batch: Batch) {
        const jump = batch.jump;
        if (!jump || jump.opening) return;
        const { dest } = jump;
        const { document, position, version } = dest;
        if (window.activeTextEditor !== batch.editor || batch.editor.document.version !== batch.version ||
            !atAnchor(batch) || !eligible(batch.editor) || document.version !== version ||
            documentSkipReason(document, true)) return clear(true, 'editor-changed');

        jump.opening = true;
        jump.hide();
        setContext('pending', false);
        setContext('canTab', false);
        const range = new vs.Range(position, position);
        try {
            const visible = window.visibleTextEditors.find(e => e.document === document);
            const editor = document === batch.editor.document ? batch.editor :
                await Promise.resolve(window.showTextDocument(document, {
                    viewColumn: visible?.viewColumn ?? batch.editor.viewColumn, preserveFocus: false, selection: range
                })).finally(watchNavigation(batch));
            if (active !== batch) return;
            if (editor !== window.activeTextEditor || editor.document !== document ||
                batch.editor.document.version !== batch.version || document.version !== version ||
                documentSkipReason(document, true)) return clear(false, 'editor-changed');
            if (!editor.selection.isEmpty || !editor.selection.active.isEqual(position) || editor.selections.length !== 1) {
                editor.selection = new vs.Selection(position, position);
            }
            editor.revealRange(range, vs.TextEditorRevealType.InCenterIfOutsideViewport);
            batch.trace?.event('jump-accepted', batch.accepted + 1);
            batch.jump = undefined;
            if (batch.early) {
                const next = batch.early;
                batch.early = undefined;
                next.editor = editor;
                active = next;
                refreshInline();
                update(vs.l10n.t('Predicting…'));
                showNext(next);
            } else {
                await request(editor, 'jump', batch.trace);
            }
        } catch {
            if (active === batch) clear(false, 'failed');
        }
    }

    // A language server can publish errors after the continuation has already left.
    function retryOnError() {
        if (!lint) return;
        const { batch, until, known } = lint;
        const { editor, originalLine, version } = batch;
        if (Date.now() > until || editor !== window.activeTextEditor || editor.document.version !== version ||
            !atAnchor(batch) || !eligible(editor)) {
            lint = undefined;
            return;
        }
        if (active || pending || !lint.changed) return;
        const priority = new Set(nearbyErrorKeys(editor.document, originalLine).filter(key => !known.has(key)));
        if (!priority.size) return;
        lint = undefined;
        void request(editor, 'lint', batch.trace, undefined, { priority });
    }

    function showNext(batch: Batch): void {
        if (active !== batch || pending || batch.settling || batch.jump) return;
        const { editor, queue, trace } = batch;
        if (editor !== window.activeTextEditor || editor.document.version !== batch.version ||
            !atAnchor(batch) || !eligible(editor)) {
            return clear(true, 'editor-changed');
        }
        if (queue.length || batch.done) cache.clear('superseded');
        if (queue.length) {
            lint = undefined;
            if (batch.accepted) trace?.event('next-queued', batch.accepted + 1);
            batch.first ??= queue[0].start === batch.anchor && queue[0].end === batch.anchor ? 'inline' : 'next-edit';
            update();
            present(batch);
        } else if (batch.done && batch.target) {
            const target = batch.target;
            batch.target = undefined;
            void offerJump(batch, target).catch(() => {
                if (active === batch) clear(false, 'failed');
            });
        } else if (batch.done) {
            active = undefined;
            if (batch.accepted) {
                void request(editor, 'continuation', trace, undefined, { lintUntil: batch.lintUntil });
                return;
            }
            update();
            setContext('active', false);
            if (lint?.batch === batch) retryOnError();
        }
    }

    function present(batch: Batch) {
        const { editor, queue, trace } = batch;
        const doc = editor.document;
        const edit = queue[0];
        if (!edit || !eligible(editor) || editor !== window.activeTextEditor) return;
        const inline = edit.start === edit.end && edit.start === doc.offsetAt(editor.selection.active);
        // A distant NES can change lines on either side of the original caret.
        batch.editLine ??= inline ? batch.originalLine : doc.positionAt(edit.start).line;
        let kind: Pending['kind'] = 'ghost';
        if (!inline) {
            const enabled = workspace.getConfiguration('editor', doc).get('inlineSuggest.enabled', true);
            kind = canUseInlineEdits && enabled ? 'edit' : 'decoration';
        }
        pending = { editor, version: doc.version, queue, kind, trace, index: batch.accepted + 1,
            prefix: batch.accepted === 0 ? batch.typedPrefix : undefined };
        trace?.presented(kind, pending.index, kind !== 'decoration' && canUseInlineEdits);
        if (inline) {
            setContext('inline', true);
            triggerInline(pending);
            return;
        }
        renderNext(pending);
    }

    function renderNext(p: Pending) {
        const { editor } = p;
        const doc = editor.document;
        const edit = p.queue[0];
        const pos = editor.selection.active;
        const canTab = p.armed || !!doc.lineAt(pos.line).text.slice(0, pos.character).trim();
        setContext('canTab', !!canTab);
        if (p.kind === 'edit') {
            // VS Code's inlineEditIsVisible also covers edits from other providers.
            p.shown = undefined;
            setContext('pending', false);
            setContext('nativeEdit', true);
            triggerInline(p);
            return;
        }
        setContext('pending', true);
        if (preview.show(editor, edit, !!canTab) && p.armed && !p.hover) {
            p.hover = true;
            void commands.executeCommand('editor.action.showHover', { focus: 'noAutoFocus' });
        }
    }

    function confirmed(p: Pending) {
        if (p.confirmed) return;
        p.confirmed = true;
        p.trace?.event('accepted', p.index);
    }

    async function accept() {
        if (active?.jump) return acceptJump(active);
        const p = pending;
        if (!p || p.kind === 'ghost' || p.applying || (p.kind === 'edit' && !p.shown)) return;
        const { editor, queue } = p;
        const doc = editor.document;
        if (window.activeTextEditor !== editor || doc.version !== p.version || !eligible(editor)) return clear();
        const edit = queue[0];
        const start = doc.positionAt(edit.start);
        if (!editor.selection.active.isEqual(start)) {
            p.trace?.event('jump', p.index);
            if (active) active.anchor = edit.start;
            p.armed = true;
            editor.selection = new vs.Selection(start, start);
            editor.revealRange(new vs.Range(start, start), vs.TextEditorRevealType.InCenterIfOutsideViewport);
            renderNext(p);
            return;
        }
        p.applying = true;
        const end = doc.positionAt(edit.end);
        try {
            if (await editor.edit(b => b.replace(new vs.Range(start, end), edit.text))) confirmed(p);
            else if (pending === p) clear(false, 'apply-failed');
        } catch { if (pending === p) clear(false, 'apply-failed'); }
    }

    function restoreSuggestion(editor: vs.TextEditor) {
        if (cache.empty || pending || (!debounce && (!active || active.done || active.first)) ||
            editor !== window.activeTextEditor || skipReason(editor, true)) return false;
        const hit = cache.take(editor);
        if (!hit) return false;
        clear(false, 'superseded');
        active = hit.batch;
        active.typedPrefix = hit.prefix;
        setContext('active', true);
        showNext(active);
        return true;
    }

    async function request(editor: vs.TextEditor, origin: EditorOrigin = 'auto', parent?: Trace, inputAt?: InputTime,
        options?: { early?: { owner: Batch; position: vs.Position }; priority?: ReadonlySet<string>; lintUntil?: number }) {
        const early = options?.early;
        const manual = origin === 'manual';
        const trace = log.begin(origin, parent, inputAt);
        const reason = early ? documentSkipReason(editor.document, true)
            : editor !== window.activeTextEditor ? 'inactive' : skipReason(editor, !manual);
        if (reason) {
            trace?.finish(reason, editor.document);
            if (!early && (origin === 'continuation' || origin === 'jump')) clear();
            return;
        }
        trace?.start();
        if (!early) {
            clear(true, 'superseded', origin === 'auto');
            setContext('active', true);
        }
        const controller = new AbortController();
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]);
        const doc = editor.document, version = doc.version, pos = early?.position ?? editor.selection.active;
        const batch: Batch = { controller, editor, version, anchor: doc.offsetAt(pos), queue: [],
            trace, accepted: 0, done: false, originalLine: pos.line, originalLines: doc.lineCount };
        if (early) early.owner.early = batch;
        else {
            active = batch;
            update(vs.l10n.t('Predicting…'));
        }
        let releasePlan: (() => void) | undefined;
        const current = () => active === batch || active?.early === batch || cache.has(batch);
        const stale = () => doc.version !== version || documentSkipReason(doc, !manual) ||
            (active === batch && (batch.editor !== window.activeTextEditor ||
                !batch.editor.selection.active.isEqual(pos) || !eligible(batch.editor)));
        const discard = () => {
            trace?.finish('stale');
            if (active === batch) clear(true);
            else if (active?.early === batch) active.early = undefined;
        };
        try {
            const token = await readToken();
            if (!token || !current()) return trace?.failure(signal, false);
            if (stale()) return discard();
            let delivered = 0;
            const path = documentPath(doc);
            const prepared = await editorContext.collect(batch.editor, pos.line, signal, options?.priority);
            releasePlan = prepared?.release;
            if (!current()) return trace?.failure(signal, false);
            signal.throwIfAborted();
            if (!prepared || stale()) return discard();
            const { context } = prepared;
            if (options?.lintUntil !== undefined && Date.now() <= options.lintUntil) {
                lint = { batch, until: options.lintUntil, known: new Set(nearbyErrorKeys(doc, pos.line)), changed: false };
            }
            if ((workspace.workspaceFolders?.length ?? 0) > 1) {
                batch.paths = [path, ...context.additionalFiles.map(f => f.relativeWorkspacePath),
                    ...context.fileDiffHistories.map(f => f.fileName)];
            }
            batch.sent = true;
            const edits = await predict(connections, {
                path,
                language: doc.languageId, text: prepared.source.contents, line: pos.line, column: pos.character,
                offset: batch.anchor, prepared,
                intent: origin === 'jump' ? 'cursor_prediction' : origin === 'lint' ? 'lint_errors' : undefined
            }, token, signal, trace, {
                target(value) {
                    if (current() && !signal.aborted) batch.target = value;
                },
                append(edit) {
                    if (!current() || signal.aborted) return;
                    delivered++;
                    batch.queue.push(edit);
                    showNext(batch);
                },
                retract() {
                    if (!current()) return;
                    batch.queue.length = 0;
                    if (active === batch) clearPreview(true, 'retracted');
                }
            });
            if (!current()) return trace?.failure(signal, false);
            // A pure cursor reply must not chain back and forth without an intervening edit.
            if (origin === 'jump' && !edits.length) batch.target = undefined;
            batch.done = true;
            batch.queue.push(...edits.slice(delivered));
            if (cache.has(batch)) {
                if (!edits.length) cache.forget(batch);
                else restoreSuggestion(batch.editor);
                if (!edits.length) trace?.empty();
                else trace?.finish(batch.first ?? (cache.has(batch) ? 'queued' : 'stale'));
                return;
            }
            showNext(batch);
            if (edits.length) trace?.finish(batch.first ?? (active?.early === batch ? 'queued' : 'stale'));
            else trace?.empty();
        } catch (error) {
            trace?.failure(signal, error instanceof TabDenied, error);
            if (cache.forget(batch)) {
                if (error instanceof TabDenied) accessDenied();
                return;
            }
            if (active?.early === batch) {
                active.early = undefined;
                if (error instanceof TabDenied) accessDenied();
                return;
            }
            if (active !== batch) return;
            clear(true, 'failed');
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
        } finally {
            releasePlan?.();
        }
    }

    // VS Code can publish edits before the corresponding selection, even across ticks.
    function afterCaret(batch: Batch, from: number, ready: () => void) {
        const resume = () => {
            if (active !== batch || batch.settling?.resume !== resume || !atAnchor(batch)) return;
            clearTimeout(timer);
            batch.settling = undefined;
            ready();
        };
        batch.settling = { from, resume };
        timer = setTimeout(() => {
            if (active !== batch || batch.settling?.resume !== resume) return;
            if (atAnchor(batch)) return resume();
            timer = setTimeout(() => {
                if (active !== batch || batch.settling?.resume !== resume) return;
                if (atAnchor(batch)) resume();
                else clear(true, 'selection-changed');
            }, 250);
        }, 0);
    }

    function normalizedChange(p: Pending | undefined, change: vs.TextDocumentContentChangeEvent) {
        // Native Tab can replay part or all of a typed prefix instead of inserting only the tail.
        const { rangeLength, rangeOffset, text } = change;
        if (p?.kind !== 'ghost' || !p.prefix || !rangeLength || rangeLength > p.prefix.length ||
            rangeOffset + rangeLength !== p.queue[0].start || text.length <= rangeLength ||
            !text.startsWith(p.prefix.slice(-rangeLength))) return change;
        return { rangeOffset: rangeOffset + rangeLength, rangeLength: 0, text: text.slice(rangeLength) };
    }

    function changed(event: vs.TextDocumentChangeEvent) {
        const editor = window.activeTextEditor;
        if (!editor || editor.document !== event.document || !event.contentChanges.length) return;
        const p = pending;
        const change = normalizedChange(p, event.contentChanges[0]);
        const batch = active;
        const edit = p?.queue[0];
        if (batch && p && edit && !event.reason && event.contentChanges.length === 1 &&
            p.editor === editor && event.document.version === p.version + 1 &&
            change.rangeOffset === edit.start && change.rangeLength === edit.end - edit.start) {
            const partial = p.kind === 'ghost' && change.text.length > 0 && change.text.length < edit.text.length &&
                edit.text.startsWith(change.text);
            if (partial || change.text === edit.text) {
                batch.version = event.document.version;
                batch.anchor = edit.start + change.text.length;
                clearTimeout(timer);
                if (partial) {
                    // Subsequent offsets already include the entire prediction.
                    p.prefix = (p.prefix ?? '') + change.text;
                    p.trace?.event('prefix-matched', p.index);
                    p.version = batch.version;
                    batch.queue[0] = { start: batch.anchor, end: batch.anchor,
                        text: edit.text.slice(change.text.length) };
                    afterCaret(batch, edit.start, () => {
                        if (pending === p) triggerInline(p);
                    });
                    return;
                }
                p.trace?.event('edit-matched', p.index);
                batch.queue.shift();
                batch.accepted++;
                batch.lintUntil = Date.now() + 2000;
                // VS Code may keep the caret at the start of a replaced range.
                if (change.rangeLength) batch.replacedStart = edit.start;
                clearPreview(false);
                afterCaret(batch, edit.start, () => {
                    if (batch.replacedStart !== undefined && batch.replacedStart !== batch.anchor &&
                        editor.document.offsetAt(editor.selection.active) === batch.replacedStart) {
                        const end = editor.document.positionAt(batch.anchor);
                        editor.selection = new vs.Selection(end, end);
                    }
                    batch.replacedStart = undefined;
                    showNext(batch);
                });
                return;
            }
        }
        const skip = documentSkipReason(event.document, true);
        const typing = !skip && !p && !event.reason && event.contentChanges.length === 1;
        if (typing) {
            const candidate = batch?.sent && !batch.done && !batch.first && !batch.accepted ? batch : undefined;
            cache.track(editor, event.contentChanges[0], candidate);
            if (candidate && cache.has(candidate)) active = undefined;
        }
        clear(p?.kind === 'edit', 'document-changed', typing);
        if (skip) {
            log.begin('auto')?.finish(skip, event.document);
            return;
        }
        if (event.reason || event.contentChanges.length !== 1) {
            log.begin('auto')?.finish(event.reason ? 'undo-redo' : 'multi-change');
            return;
        }
        const wait: Debounce = { editor, inputAt: log.inputTime(),
            version: event.document.version, start: change.rangeOffset,
            end: change.rangeOffset + change.text.length };
        debounce = wait;
        setContext('active', true);
        timer = setTimeout(() => {
            if (debounce !== wait) return;
            // With zero debounce the selection can still be at the pre-insertion column.
            if (!cache.empty && wait.anchor === undefined && editor.document.offsetAt(editor.selection.active) === wait.start) {
                wait.awaitingCaret = true;
                timer = setTimeout(() => finishDebounce(wait), 250);
            } else finishDebounce(wait);
        }, editorDebounceMs());
    }

    function finishDebounce(wait: Debounce) {
        if (debounce !== wait) return;
        if (!sameInput(wait)) return clear(false, 'selection-changed');
        if (restoreSuggestion(wait.editor)) return;
        clearTimeout(timer);
        debounce = undefined;
        setContext('active', false);
        void request(wait.editor, 'auto', undefined, wait.inputAt);
    }

    function sameInput(wait: Debounce, interim = false) {
        const { editor } = wait;
        if (editor !== window.activeTextEditor || editor.document.version !== wait.version ||
            !editor.selection.isEmpty || editor.selections.length !== 1) return false;
        const at = editor.document.offsetAt(editor.selection.active);
        // The selection update for typing (including auto-pairs) follows the document event.
        if (interim && at === wait.start && wait.end > wait.start) return true;
        if (wait.anchor === undefined && at >= wait.start && at <= wait.end) wait.anchor = at;
        return wait.anchor === at;
    }

    function atAnchor(batch: Batch) {
        const at = batch.editor.document.offsetAt(batch.editor.selection.active);
        return at === batch.anchor || at === batch.replacedStart;
    }

    function selectionChanged(event: vs.TextEditorSelectionChangeEvent) {
        const editor = event.textEditor;
        if (editor !== window.activeTextEditor) return;
        if (active?.jump?.opening && editor.document === active.jump.dest.document) {
            if (event.kind !== undefined && (!editor.selection.isEmpty ||
                !editor.selection.active.isEqual(active.jump.dest.position))) clear(false, 'selection-changed');
            return;
        }
        if (lint && (!atAnchor(lint.batch) || !eligible(editor))) lint = undefined;
        if (debounce && !sameInput(debounce, event.kind === undefined)) return clear(true, 'selection-changed');
        if (debounce?.awaitingCaret && debounce.anchor !== undefined) return finishDebounce(debounce);
        if (debounce && restoreSuggestion(editor)) return;
        if (!active) return;
        if (editor !== active.editor || !eligible(editor)) return clear(true, 'selection-changed');
        if (atAnchor(active)) return active.settling?.resume();
        // Consecutive document events can precede the final caret event for typing.
        if (event.kind === undefined && active.settling?.from === editor.document.offsetAt(editor.selection.active)) return;
        const at = editor.document.offsetAt(editor.selection.active);
        if (pending && pending.kind !== 'ghost' && pending.version === editor.document.version &&
            at === pending.queue[0].start) {
            active.anchor = at;
            pending.armed = true;
            renderNext(pending);
            return;
        }
        clear(true, 'selection-changed');
    }

    const inlineOwners = new WeakMap<vs.InlineCompletionItem, { owner: Pending; anchor: number }>();
    const inlineProvider: vs.InlineCompletionItemProvider = {
        ...(canUseInlineEdits ? {
            handleDidShowCompletionItem(item: vs.InlineCompletionItem) {
                const entry = inlineOwners.get(item);
                if (!entry) return;
                const { owner, anchor } = entry;
                owner.trace?.event('inline-shown', owner.index);
                if (owner.kind === 'edit' && owner === pending && active?.anchor === anchor &&
                    owner.editor === window.activeTextEditor && owner.version === owner.editor.document.version) {
                    owner.shown = item;
                    setContext('pending', true);
                }
            },
            handleEndOfLifetime(item: vs.InlineCompletionItem, reason?: {
                kind: number; supersededBy?: vs.InlineCompletionItem; userTypingDisagreed?: boolean;
            }) {
                const owner = inlineOwners.get(item)?.owner;
                inlineOwners.delete(item);
                if (owner?.trace) {
                    const kinds = (vs as typeof vs & {
                        InlineCompletionEndOfLifeReasonKind?: { Accepted: number; Rejected: number; Ignored: number }
                    }).InlineCompletionEndOfLifeReasonKind;
                    if (reason && kinds && reason.kind === kinds.Accepted) confirmed(owner);
                    else if (reason && kinds && reason.kind === kinds.Rejected) {
                        owner.trace.event('inline-ended', owner.index, 'rejected');
                    } else if (reason && kinds && reason.kind === kinds.Ignored) {
                        owner.trace.event('inline-ended', owner.index, reason.supersededBy ? 'replaced' :
                            reason.userTypingDisagreed ? 'typing' : 'ignored');
                    } else owner.trace.event('inline-ended', owner.index, 'unknown');
                }
                if (pending?.shown === item) {
                    pending.shown = undefined;
                    setContext('pending', false);
                }
            }
        } : {}),
        provideInlineCompletionItems(doc, pos) {
            const p = pending;
            if (!p || p.kind === 'decoration' || p.editor !== window.activeTextEditor || doc !== p.editor.document ||
                doc.version !== p.version || !active || doc.offsetAt(pos) !== active.anchor) return [];
            const edit = p.queue[0];
            const range = p.kind === 'ghost' ? new vs.Range(pos, pos)
                : new vs.Range(doc.positionAt(edit.start), doc.positionAt(edit.end));
            const item: vs.InlineCompletionItem & { isInlineEdit?: boolean } =
                new vs.InlineCompletionItem(edit.text, range);
            if (p.kind === 'edit') item.isInlineEdit = true;
            p.trace?.event('inline-provided', p.index);
            inlineOwners.set(item, { owner: p, anchor: active.anchor });
            return [item];
        }
    };
    type RegisterInline = (selector: vs.DocumentSelector, provider: vs.InlineCompletionItemProvider,
        metadata: { groupId: string; displayName: string; excludes: string[] }) => vs.Disposable;
    let inline: vs.Disposable | undefined;
    let exclusionTarget: string | undefined;

    function refreshInline() {
        const doc = window.activeTextEditor?.document;
        const uri = doc && canUseInlineEdits && config().get('excludeCopilot', true) &&
            !documentSkipReason(doc, true) ? doc.uri : undefined;
        const root = uri && workspace.getWorkspaceFolder(uri)?.uri;
        const key = root?.toString() ?? uri?.scheme;
        if (inline && key === exclusionTarget) return;
        inline?.dispose();
        exclusionTarget = key;
        if (uri) {
            try {
                const register = vs.languages.registerInlineCompletionItemProvider as RegisterInline;
                const selector = root ? { scheme: root.scheme, pattern: new vs.RelativePattern(root, '**/*') }
                    : { scheme: uri.scheme };
                inline = register(selector,
                    inlineProvider, { groupId: 'issacy.cursor-tab', displayName: 'Cursor Tab',
                        excludes: ['completions', 'nes', 'github.copilot'] });
                return;
            } catch {
                canUseInlineEdits = false;
                exclusionTarget = undefined;
                void window.showWarningMessage(vs.l10n.t('Cursor Tab: Copilot exclusion unavailable. Using standard inline suggestions.'));
            }
        }
        inline = vs.languages.registerInlineCompletionItemProvider({ scheme: '*' }, inlineProvider);
    }

    context.subscriptions.push(status, loginChanged,
        context.secrets.onDidChange(event => {
            if (event.key === secret && !session.signal.aborted) void checkLogin();
        }),
        { dispose() { inline?.dispose(); } },
        workspace.onDidChangeConfiguration(event => {
            const patternsChanged = event.affectsConfiguration('cursorTab.editor.excludeGlobs');
            if (patternsChanged) exclusions = readExclusions();
            if (patternsChanged || event.affectsConfiguration('cursorTab.editor.maxFileChars') ||
                event.affectsConfiguration('cursorTab.editor.largeFileThresholdChars') ||
                event.affectsConfiguration('cursorTab.editor.largeFileContextRadius') ||
                event.affectsConfiguration('cursorTab.editor.enabledLanguages') ||
                event.affectsConfiguration('cursorTab.editor.enabled')) {
                const toggled = event.affectsConfiguration('cursorTab.editor.enabled');
                editorContext.reset(toggled);
                if (toggled && editorEnabled() && loginState === 'ready') void readToken();
                clear(true, 'settings-changed');
            } else if (event.affectsConfiguration('cursorTab.excludeCopilot')) refreshInline();
        }),
        commands.registerCommand('cursorTab.options', () => showOptions(context, log, loginIssue, loginChanged.event)),
        commands.registerCommand('cursorTab.signIn', signIn),
        commands.registerCommand('cursorTab.signOut', async () => {
            if (session.signal.aborted) return;
            session.abort();
            signingIn?.abort();
            editorContext.reset(true);
            terminal.pause();
            connections.reset();
            clear(true, 'sign-out');
            const results = await Promise.allSettled([setEnabled(false), context.secrets.delete(secret)]);
            session = new AbortController();
            if (results[1].status === 'fulfilled') setLogin('missing');
            else await checkLogin();
            for (const result of results) if (result.status === 'rejected') throw result.reason;
            void window.showInformationMessage(vs.l10n.t('Cursor Tab: Local session removed.'));
        }),
        commands.registerCommand('cursorTab.toggle', toggle),
        commands.registerCommand('cursorTab.suggest', () => window.activeTextEditor
            ? request(window.activeTextEditor, 'manual') : log.begin('manual')?.finish('inactive')),
        commands.registerCommand('cursorTab.accept', accept),
        commands.registerCommand('cursorTab.dismiss', () => clear(true, 'dismissed')),
        workspace.onDidChangeWorkspaceFolders(() => {
            editorContext.reset();
            clear(true, 'workspace-changed');
        }),
        vs.languages.onDidChangeDiagnostics(event => {
            if (!lint) return;
            const current = lint.batch.editor.document.uri.toString();
            if (!event.uris.some(uri => uri.toString() === current)) return;
            lint.changed = true;
            retryOnError();
        }),
        workspace.onDidCloseTextDocument(doc => {
            cache.close(doc);
            if (lint?.batch.editor.document === doc) lint = undefined;
            if (active?.jump?.dest.document === doc) clear(false, 'editor-changed');
            editorContext.close(doc);
        }),
        window.onDidChangeVisibleTextEditors(editors => editors.forEach(e => editorContext.observe(e))),
        window.onDidChangeTextEditorVisibleRanges(e => editorContext.observe(e.textEditor)),
        workspace.onDidOpenTextDocument(doc => {
            // VS Code reopens the document when its language mode changes.
            editorContext.open(doc);
            if (doc === window.activeTextEditor?.document) clear(true, 'editor-changed');
        }),
        workspace.onDidChangeTextDocument(event => {
            if (event.contentChanges.length) {
                rejected.clear();
                if (active?.jump?.dest.document === event.document ||
                    (active?.jump?.opening && active.editor.document === event.document)) clear(false, 'document-changed');
            }
            editorContext.change(event);
            changed(event);
        }),
        window.onDidChangeActiveTextEditor(editor => {
            if (editor) editorContext.observe(editor);
            // Switching tabs can briefly leave VS Code with no active text editor.
            if (active?.jump?.opening && (!editor || editor.document === active.jump.dest.document)) return;
            clear(false, 'editor-changed');
        }),
        window.onDidChangeTextEditorSelection(event => {
            if (event.textEditor === window.activeTextEditor) editorContext.rememberErrors(event.textEditor.document);
            selectionChanged(event);
        }),
        { dispose() { cache.clear('reset'); active?.stopWarning?.(); loginRevision++; session.abort(); editorContext.dispose(); clearTimeout(timer); active?.early?.controller.abort(); active?.controller.abort(); active = undefined; signingIn?.abort(); } }
    );
    return checkLogin();
}
