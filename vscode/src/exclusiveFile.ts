import { open, unlink } from 'node:fs/promises';

// Take ownership before writing so a partial write cannot poison later retries.
export async function writeExclusive(path: string, bytes: Buffer, mode: number) {
    const file = await open(path, 'wx', mode);
    try {
        try {
            await file.writeFile(bytes);
        } finally {
            await file.close();
        }
    } catch (error) {
        await unlink(path).catch(() => {});
        throw error;
    }
}
