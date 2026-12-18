import * as vs from 'vscode';
import type { Destination } from './navigation';
import type { Edit } from './transport';

function lineCount(text: string) {
    if (!text) return 0;
    const lines = text.split(/\r?\n/);
    if (!lines[lines.length - 1]) lines.pop();
    return lines.length;
}

function describe(removed: string, added: string, languageId: string) {
    const multiline = /[\r\n]/.test(removed + added);
    const action = !added ? vs.l10n.t('Delete') : removed ? vs.l10n.t('Replace') : vs.l10n.t('Insert');
    const hover = new vs.MarkdownString();
    hover.appendText(action + '  ·  Cursor Tab\n');
    if (removed) {
        hover.appendText('− ' + vs.l10n.t('Before') + '\n');
        hover.appendCodeblock(removed, languageId);
    }
    if (added) {
        hover.appendText('+ ' + vs.l10n.t('After') + '\n');
        hover.appendCodeblock(added, languageId);
    }
    const snippet = added.split(/\r?\n/).find(line => line.trim())?.trim() ?? '';
    const sample = [...snippet.slice(0, 85)].slice(0, 60).join('');
    const brief = sample + (sample.length < snippet.length ? '…' : '');
    const label = multiline ? '−' + lineCount(removed) + '  +' + lineCount(added) + '  ' + brief :
        !added ? '− ' + action : (removed ? '→ ' : '+ ') + (brief || action);
    return { hover, label, expanded: multiline || sample.length < snippet.length };
}

export function createPreview(context: vs.ExtensionContext) {
    const create = vs.window.createTextEditorDecorationType;
    const removed = create({
        backgroundColor: new vs.ThemeColor('diffEditor.removedTextBackground'),
        textDecoration: 'line-through'
    });
    const gutter = create({
        gutterIconPath: vs.Uri.joinPath(context.extensionUri, 'assets', 'next-edit.svg'),
        gutterIconSize: 'contain',
        overviewRulerColor: new vs.ThemeColor('editorOverviewRuler.modifiedForeground'),
        overviewRulerLane: vs.OverviewRulerLane.Right
    });
    const hint = create({
        after: { color: new vs.ThemeColor('editorCodeLens.foreground'), margin: '0 0 0 1.6em' }
    });
    const target = create({ after: { margin: '0 0 0 0.75em' } });
    const types = [removed, gutter, hint, target];
    context.subscriptions.push(...types);

    function clear(editor: vs.TextEditor) {
        for (const type of types) editor.setDecorations(type, []);
    }

    function show(editor: vs.TextEditor, edit: Edit, canTab: boolean) {
        const { document: doc } = editor;
        const start = doc.positionAt(edit.start);
        const end = doc.positionAt(edit.end);
        const caret = editor.selection.active;
        const delta = start.line - caret.line;
        const at = caret.isEqual(start);
        const shortcut = process.platform === 'darwin' ? '⌘⌥]' : 'Ctrl+Alt+]';
        const source = doc.getText();
        const old = source.slice(edit.start, edit.end);
        const { hover, label, expanded } = describe(old, edit.text, doc.languageId);
        const location = delta === 0 ? vs.l10n.t('Column {0}', start.character + 1)
            : (delta < 0 ? '↑ ' : '↓ ') + Math.abs(delta) + '  ·  ' + vs.l10n.t('Line {0}', start.line + 1);
        const destination = at ? vs.l10n.t('Apply') : location;
        const message = canTab ? destination : shortcut + '  ' + destination;
        const range = new vs.Range(start, end);
        const tail = doc.lineAt(caret.line).range.end;
        const marker = new vs.Range(start, start);
        editor.setDecorations(removed, old ? [range] : []);
        editor.setDecorations(gutter, [marker]);
        editor.setDecorations(hint, delta ? [{
            range: new vs.Range(tail, tail), hoverMessage: hover,
            renderOptions: { after: { contentText: message } }
        }] : []);
        const color = edit.text ? 'diffEditor.insertedTextBackground' : 'diffEditor.removedTextBackground';
        editor.setDecorations(target, [{
            range, hoverMessage: hover,
            renderOptions: { after: {
                backgroundColor: new vs.ThemeColor(color),
                contentText: ' ' + label + (delta || (at && canTab) ? '' : '   ·  ' + message) + ' '
            } }
        }]);
        return expanded && at;
    }

    function jump(editor: vs.TextEditor, dest: Destination, contentText: string) {
        const tail = editor.document.lineAt(editor.selection.active.line).range.end;
        editor.setDecorations(hint, [{
            range: new vs.Range(tail, tail),
            renderOptions: { after: { contentText } }
        }]);
        const marker = new vs.Range(dest.position, dest.position);
        dest.visible?.setDecorations(gutter, [marker]);
        return () => {
            editor.setDecorations(hint, []);
            dest.visible?.setDecorations(gutter, []);
        };
    }

    return { show, clear, jump };
}
