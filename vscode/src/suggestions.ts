import type { Edit, Snapshot } from './transport';

const shells: Record<string, [string, string]> = {
    powershell: ['powershell', 'ps1'], pwsh: ['powershell', 'ps1'],
    bash: ['shellscript', 'sh'], gitbash: ['shellscript', 'sh'], sh: ['shellscript', 'sh'],
    zsh: ['shellscript', 'zsh'], fish: ['fish', 'fish'], cmd: ['bat', 'cmd']
};

const controls = /[\x00-\x1f\x7f-\x9f\u2028-\u202e\u2066-\u2069]/;

export function snapshot(text: string, offset: number, shell: string): Snapshot | undefined {
    const name = shell.toLowerCase();
    if (!Number.isInteger(offset) || offset < 0 || offset > text.length ||
        !text.trim() || controls.test(text)) return;
    const [language, ext] = Object.hasOwn(shells, name) ? shells[name] : shells.sh;
    return { path: 'terminal.' + ext, language, text, line: 0, column: offset, offset };
}

export function suggestion(doc: Snapshot, edits: Edit[]) {
    const edit = edits[0];
    const { offset, text } = doc;
    if (edits.length !== 1 || edit.start !== offset || edit.end !== offset ||
        !edit.text.trim() || controls.test(edit.text)) return;
    const start = text.slice(0, offset).lastIndexOf(' ') + 1;
    const label = text.slice(start, offset) + edit.text;
    return { label, replacementRange: [start, offset] as const, detail: 'Cursor Tab' };
}
