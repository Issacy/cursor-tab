import * as vs from 'vscode';
import type { CursorTarget } from './transport';

export type Destination = {
    document: vs.TextDocument;
    version: number;
    position: vs.Position;
    visible?: vs.TextEditor;
    label: string;
};

function normalize(path: string) {
    return path.replace(/\\/g, '/').replace(/^(\.\/)+/, '');
}

function candidates(source: vs.TextDocument, raw: string) {
    const path = normalize(raw);
    if (!path || /[\x00-\x1f]/.test(path) || path.split('/').includes('..')) return [];
    const { workspace } = vs;
    const folders = workspace.workspaceFolders ?? [];
    const home = workspace.getWorkspaceFolder(source.uri);
    const uris = new Map<string, vs.Uri>();
    const add = (uri: vs.Uri) => uris.set(uri.toString(), uri);
    const absolute = /^(?:[a-z]:)?\//i.test(path);
    const matches = workspace.textDocuments.filter(doc => !doc.isClosed &&
        (normalize(workspace.asRelativePath(doc.uri, false)) === path ||
        (absolute && (doc.uri.path === path || normalize(doc.uri.fsPath ?? '') === path))));
    // Preserve remote authorities and virtual file schemes. A response is a file path, never a command URI.
    if (absolute) {
        const sameHost = (uri: vs.Uri) => uri.scheme === source.uri.scheme && uri.authority === source.uri.authority;
        for (const doc of matches) if (sameHost(doc.uri)) add(doc.uri);
        for (const { uri } of folders) {
            if (!sameHost(uri)) continue;
            for (const root of [uri.path, uri.fsPath]) {
                if (!root) continue;
                const prefix = normalize(root).replace(/\/$/, '') + '/';
                if (path.startsWith(prefix)) add(vs.Uri.joinPath(uri, path.slice(prefix.length)));
            }
        }
    } else if (!path.includes(':')) {
        for (const f of folders) {
            if (folders.length > 1 && path.startsWith(f.name + '/')) add(vs.Uri.joinPath(f.uri, path.slice(f.name.length + 1)));
        }
        if (home) add(vs.Uri.joinPath(home.uri, path));
        for (const doc of matches) add(doc.uri);
        for (const f of folders) add(vs.Uri.joinPath(f.uri, path));
    }
    return [...uris.values()];
}

export async function resolveDestination(source: vs.TextDocument, target: CursorTarget, signal: AbortSignal) {
    for (const uri of candidates(source, target.relativePath)) {
        if (signal.aborted || uri.toString() === source.uri.toString()) return;
        let document = vs.workspace.textDocuments.find(doc => !doc.isClosed && doc.uri.toString() === uri.toString());
        if (!document) {
            try { document = await vs.workspace.openTextDocument(uri); }
            catch { continue; }
        }
        const row = target.lineNumberOneIndexed - 1;
        if (signal.aborted || document.isClosed || row >= document.lineCount || document === source) return;
        const line = document.lineAt(row);
        const column = line.isEmptyOrWhitespace ? 0 : line.firstNonWhitespaceCharacterIndex;
        const position = new vs.Position(row, column);
        const visible = vs.window.visibleTextEditors.find(e => e.document === document);
        const label = vs.workspace.asRelativePath(document.uri, true) + ':' + (row + 1);
        return { document, version: document.version, position, visible, label };
    }
}

// Cursor drops a repeatedly dismissed destination until the next edit or expiry.
export class RejectedJumps {
    private readonly recent = new Map<string, { count: number; at: number }>();

    private key(dest: Destination) {
        return dest.document.uri.toString() + ':' + dest.position.line;
    }

    clear() { this.recent.clear(); }

    has(dest: Destination) {
        for (const [key, value] of this.recent) {
            if (Date.now() - value.at > 30000) this.recent.delete(key);
        }
        return (this.recent.get(this.key(dest))?.count ?? 0) >= 2;
    }

    dismiss(dest: Destination) {
        const key = this.key(dest);
        const count = this.recent.get(key)?.count ?? 0;
        this.recent.delete(key);
        this.recent.set(key, { count: count + 1, at: Date.now() });
        if (this.recent.size > 5) this.recent.delete(this.recent.keys().next().value!);
    }
}
