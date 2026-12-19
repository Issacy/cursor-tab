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

export function documentPath(doc: vs.TextDocument) {
    const { workspace } = vs;
    const folders = workspace.workspaceFolders ?? [];
    if (folders.length > 1) {
        const root = workspace.getWorkspaceFolder(doc.uri);
        if (root && folders.some(f => f.uri.toString() !== root.uri.toString() && f.name === root.name)) return normalize(doc.uri.path);
    }
    return normalize(workspace.asRelativePath(doc.uri, folders.length > 1));
}

async function candidates(source: vs.TextDocument, raw: string, paths: readonly string[]) {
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
        if (folders.length > 1) {
            // An explicit root is authoritative. Never fall back to a namesake on failure.
            const named = folders.filter(f => path.startsWith(f.name + '/'));
            const roots = named.length ? named : folders.filter(f => paths.includes(f.name + '/' + path));
            if (roots.length > 1) return [];
            if (roots.length === 1) {
                const [root] = roots;
                const name = named.length ? path : root.name + '/' + path;
                const open = workspace.textDocuments.filter(doc => !doc.isClosed && documentPath(doc) === name);
                if (open.length > 1) return [];
                return [open[0]?.uri ?? vs.Uri.joinPath(root.uri, name.slice(root.name.length + 1))];
            }
            // No identity from this request. A background tab alone cannot resolve a collision.
            const files = await Promise.all(folders.map(async f => {
                const uri = vs.Uri.joinPath(f.uri, path);
                if (matches.some(doc => doc.uri.toString() === uri.toString())) return uri;
                try { return (await workspace.fs.stat(uri)).type & vs.FileType.File ? uri : undefined; }
                catch (error) {
                    if ((error as { code?: string }).code !== 'FileNotFound') throw error;
                }
            }));
            const existing = files.filter((uri): uri is vs.Uri => !!uri);
            return existing.length === 1 ? existing : [];
        }
        if (home) add(vs.Uri.joinPath(home.uri, path));
        for (const doc of matches) add(doc.uri);
        for (const f of folders) add(vs.Uri.joinPath(f.uri, path));
    }
    return [...uris.values()];
}

export async function resolveDestination(source: vs.TextDocument, target: CursorTarget, signal: AbortSignal, paths: readonly string[] = [], lineDelta = 0) {
    for (const uri of await candidates(source, target.relativePath, paths)) {
        if (signal.aborted) return;
        let document = vs.workspace.textDocuments.find(doc => !doc.isClosed && doc.uri.toString() === uri.toString());
        if (!document) {
            try { document = await vs.workspace.openTextDocument(uri); }
            catch { continue; }
        }
        const row = target.lineNumberOneIndexed - 1 + (document === source ? lineDelta : 0);
        if (signal.aborted || document.isClosed || row < 0 || row >= document.lineCount) return;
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
