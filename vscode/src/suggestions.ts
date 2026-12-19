import type { TerminalFilterReason, Trace } from './logging';
import type { Edit, Snapshot } from './transport';

const shells: Record<string, [string, string]> = {
    powershell: ['powershell', 'ps1'], pwsh: ['powershell', 'ps1'],
    bash: ['shellscript', 'sh'], gitbash: ['shellscript', 'sh'], sh: ['shellscript', 'sh'],
    zsh: ['shellscript', 'zsh'], fish: ['fish', 'fish'], cmd: ['bat', 'cmd']
};

const controls = /[\x00-\x1f\x7f-\x9f\u2028-\u202e\u2066-\u2069]/;

function textIssue(text: string) {
    if (/[\r\n\u2028\u2029]/.test(text)) return 'multiline';
    if (!text.trim()) return 'blank';
    if (controls.test(text)) return 'control-character';
}

export function snapshot(text: string, offset: number, shell: string, trace?: Trace): Snapshot | undefined {
    const name = shell.toLowerCase();
    if (!Number.isInteger(offset) || offset < 0 || offset > text.length) return trace?.filter('invalid-caret');
    const issue = textIssue(text);
    if (issue) return trace?.filter(issue);
    const [language, ext] = Object.hasOwn(shells, name) ? shells[name] : shells.sh;
    return { path: 'terminal.' + ext, language, text, line: 0, column: offset, offset };
}

function insertionIssue(edit: Edit, offset: number): TerminalFilterReason | undefined {
    if (edit.start !== edit.end) return 'replacement';
    if (edit.start !== offset) return 'off-caret';
    return textIssue(edit.text);
}

export function suggestion(doc: Snapshot, edits: Edit[], trace?: Trace) {
    const { offset, text } = doc;
    let reason: TerminalFilterReason | undefined;
    for (const edit of edits) {
        reason = insertionIssue(edit, offset);
        if (reason) continue;
        const start = text.slice(0, offset).lastIndexOf(' ') + 1;
        const label = text.slice(start, offset) + edit.text;
        return { label, replacementRange: [start, offset] as const, detail: 'Cursor Tab' };
    }
    if (reason) trace?.filter(reason);
}
