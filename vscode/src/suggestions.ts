import type { TerminalFilterReason, Trace } from './logging';
import type { Edit, Snapshot } from './transport';

const shells: Record<string, [string, string]> = {
    powershell: ['powershell', 'ps1'], pwsh: ['powershell', 'ps1'],
    bash: ['shellscript', 'sh'], gitbash: ['shellscript', 'sh'], sh: ['shellscript', 'sh'],
    zsh: ['shellscript', 'zsh'], fish: ['fish', 'fish'], cmd: ['bat', 'cmd']
};

const lineBreak = /[\r\n\u2028\u2029]/;
const controls = /[\x00-\x1f\x7f-\x9f\u2028-\u202e\u2066-\u2069]/;

function textIssue(text: string) {
    if (lineBreak.test(text)) return 'multiline';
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

export function suggestion(doc: Snapshot, edits: Edit[], trace?: Trace) {
    const { offset, text } = doc;
    let reason: TerminalFilterReason | undefined;
    for (const edit of edits) {
        if (edit.start !== edit.end) { reason = 'replacement'; continue; }
        if (edit.start !== offset) { reason = 'off-caret'; continue; }
        const [insertion] = edit.text.split(lineBreak, 1);
        reason = !insertion && edit.text ? 'multiline' : textIssue(insertion);
        if (reason) continue;
        const start = text.slice(0, offset).lastIndexOf(' ') + 1;
        const label = text.slice(start, offset) + insertion;
        return { label, replacementRange: [start, offset] as const, detail: 'Cursor Tab' };
    }
    if (reason) trace?.filter(reason);
}
