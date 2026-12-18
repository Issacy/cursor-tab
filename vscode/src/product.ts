import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export const proposals = ['inlineCompletionsAdditions', 'terminalCompletionProvider'] as const;
const id = 'issacy.cursor-tab';

export async function inspectProduct(appRoot: string) {
    const path = join(appRoot, 'product.json');
    const stat = await lstat(path);
    if (!stat.isFile() || stat.size > 8 * 1024 * 1024) throw new Error('Invalid product file');
    const bytes = await readFile(path);
    const original = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    const product = JSON.parse(original);
    if (!product.nameShort || !product.applicationName) throw new Error('Unknown application');
    const map = product.extensionEnabledApiProposals ??= {};
    if (typeof map !== 'object' || Array.isArray(map)) throw new Error('Invalid proposal map');
    const keys = Object.keys(map).filter(key => key.toLowerCase() === id);
    const key = keys[0] ?? id;
    const existing = keys.length ? map[key] : [];
    if (keys.length > 1 || !Array.isArray(existing) || existing.some(x => typeof x !== 'string')) {
        throw new Error('Invalid proposal entry');
    }
    const configured = proposals.every(name => existing.includes(name));
    map[key] = Array.from(new Set([...existing, ...proposals]));
    const updated = Buffer.from(JSON.stringify(product, null, 2) + '\n');
    return { configured, path, bytes, updated, mode: stat.mode & 0o777 };
}

export async function grant(plan: Awaited<ReturnType<typeof inspectProduct>>, storage: string) {
    const { path, bytes, updated, mode } = plan;
    const hash = createHash('sha256').update(bytes).digest('hex');
    const backup = join(storage, hash + '.product.json');
    await mkdir(storage, { recursive: true });
    try {
        await writeFile(backup, bytes, { flag: 'wx', mode: 0o600 });
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
    if (!(await readFile(backup)).equals(bytes)) throw new Error('Invalid backup');
    const temp = path + '.' + randomUUID() + '.tmp';
    await writeFile(temp, updated, { flag: 'wx', mode });
    try {
        if (!(await lstat(path)).isFile() || !(await readFile(path)).equals(bytes)) {
            throw new Error('Installation changed');
        }
        await rename(temp, path);
    } finally {
        await unlink(temp).catch(() => {});
    }
    if (!(await readFile(path)).equals(updated)) throw new Error('Verification failed');
    return backup;
}
