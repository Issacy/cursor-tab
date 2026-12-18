import type { Trace } from './logging';
import type { Edit, Snapshot } from './transport';

const shells: Record<string, [string, string]> = {
    powershell: ['powershell', 'ps1'], pwsh: ['powershell', 'ps1'],
    bash: ['shellscript', 'sh'], gitbash: ['shellscript', 'sh'], sh: ['shellscript', 'sh'],
    zsh: ['shellscript', 'zsh'], fish: ['fish', 'fish'], cmd: ['bat', 'cmd']
};

const controls = /[\x00-\x1f\x7f-\x9f\u2028-\u202e\u2066-\u2069]/;

function invalidText(text: string, trace?: Trace) {
    if (!text.trim() || controls.test(text)) {
        trace?.filter(/[\r\n\u2028\u2029]/.test(text) ? 'multiline' : !text.trim() ? 'blank' : 'control-character');
        return true;
    }
    return false;
}

export function snapshot(text: string, offset: number, shell: string, trace?: Trace): Snapshot | undefined {
    const name = shell.toLowerCase();
    if (!Number.isInteger(offset) || offset < 0 || offset > text.length) return trace?.filter('invalid-caret');
    if (invalidText(text, trace)) return;
    const [language, ext] = Object.hasOwn(shells, name) ? shells[name] : shells.sh;
    return { path: 'terminal.' + ext, language, text, line: 0, column: offset, offset };
}

export function suggestion(doc: Snapshot, edits: Edit[], trace?: Trace) {
    const edit = edits[0];
    const { offset, text } = doc;
    if (!edits.length) return;
    if (edits.length !== 1) return trace?.filter('multiple-edits');
    if (edit.start !== edit.end) return trace?.filter('replacement');
    if (edit.start !== offset) return trace?.filter('off-caret');
    if (invalidText(edit.text, trace)) return;
    const start = text.slice(0, offset).lastIndexOf(' ') + 1;
    const label = text.slice(start, offset) + edit.text;
    return { label, replacementRange: [start, offset] as const, detail: 'Cursor Tab' };
}
