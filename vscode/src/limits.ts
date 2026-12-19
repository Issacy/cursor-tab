import { workspace } from 'vscode';

export const requestTimeoutMs = 10_000;

export function suggestionDebounceMs() {
    const ms = workspace.getConfiguration('cursorTab').get<number>('editor.debounceMs', 250);
    return Number.isInteger(ms) && ms >= 0 && ms <= 2_147_483_647 ? ms : 250;
}

export function fileLimits() {
    const config = workspace.getConfiguration('cursorTab');
    const bound = (key: string, min: number, max: number) => {
        const value = config.get<number>('editor.' + key, max);
        return Number.isInteger(value) ? Math.max(min, Math.min(max, value)) : max;
    };
    const threshold = bound('largeFileThresholdChars', 1, 50_000);
    // An old zero meant unlimited. Use the largest supported value on upgrade.
    const limit = config.get<number>('editor.maxFileChars') === 0 ? 5_000_000
        : bound('maxFileChars', threshold, 5_000_000);
    return { limit, threshold, radius: bound('largeFileContextRadius', 0, 300) };
}
