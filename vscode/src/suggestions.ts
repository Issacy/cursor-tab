import type { Edit, Snapshot } from './transport';

const shells: Record<string, [string, string]> = {
    powershell: ['powershell', 'ps1'], pwsh: ['powershell', 'ps1'],
    bash: ['shellscript', 'sh'], gitbash: ['shellscript', 'sh'], sh: ['shellscript', 'sh'],
    zsh: ['shellscript', 'zsh'], fish: ['fish', 'fish'], cmd: ['bat', 'cmd']
};

const controls = /[\x00-\x1f\x7f-\x9f\u2028-\u202e\u2066-\u2069]/;
function sensitive(text: string) {
    return /password|passwd|passphrase|secret|token|credential|(?:api|private|access)[_-]?key|authorization|bearer|cookie|\.env\b|\.ssh\b/i.test(text) ||
        /\b(?:login|auth|export|setx?|sshpass|printenv|env|sudo)\b/i.test(text) ||
        /(?:^|\s)(?:-[upH]|--(?:user|header|data|password|key|pass))/i.test(text) ||
        /\bredis-cli\b.*\s-a/i.test(text) ||
        /\w+:\/\/\S+@|(?:^|[\s?])\w+=|(?:gh[pousr]_|github_pat_|sk-|AKIA|eyJ)[\w-]+|[\w+/=-]{40,}/i.test(text);
}

export function snapshot(text: string, offset: number, shell: string): Snapshot | undefined {
    const name = shell.toLowerCase();
    if (!Object.hasOwn(shells, name) || text.length > 512 || /^\s/.test(text) ||
        !Number.isInteger(offset) || offset < 2 || offset > text.length ||
        (offset < text.length && text[offset] !== ' ') ||
        controls.test(text) || sensitive(text) || /[;&|<>\x60]/.test(text)) return;
    const [language, ext] = shells[name];
    return { path: 'terminal.' + ext, language, text, line: 0, column: offset, offset };
}

export function suggestion(doc: Snapshot, edits: Edit[]) {
    const edit = edits[0];
    const { offset, text } = doc;
    if (edits.length !== 1 || edit.start !== offset || edit.end !== offset ||
        !edit.text.trim() || edit.text.length > 256 || controls.test(edit.text) ||
        /[;&|<>\x60$()]/.test(edit.text) || sensitive(edit.text)) return;
    const start = text.lastIndexOf(' ', offset - 1) + 1;
    const label = text.slice(start, offset) + edit.text;
    return { label, replacementRange: [start, offset] as const, detail: 'Cursor Tab' };
}
