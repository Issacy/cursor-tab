import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

async function session(response: Response) {
    const reader = response.body?.getReader();
    if (!reader) throw new Error('Missing session');
    const chunks: Buffer[] = [];
    let size = 0;
    while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > 65536) {
            await reader.cancel();
            throw new Error('Invalid session size');
        }
        chunks.push(Buffer.from(value));
    }
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
}

// Only this explicit, user-initiated browser flow can create a session.
export async function login(
    open: (url: string) => PromiseLike<boolean>, signal: AbortSignal,
    request = fetch, interval = 1500
): Promise<string> {
    signal.throwIfAborted();
    const verifier = randomBytes(32).toString('base64url');
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    const uuid = randomUUID();
    const query = new URLSearchParams({ uuid, challenge, mode: 'login', redirectTarget: 'cli' });
    if (!await open('https://cursor.com/loginDeepControl?' + query)) {
        throw new Error('Browser unavailable');
    }
    const poll = new URL('https://api2.cursor.sh/auth/poll');
    poll.search = new URLSearchParams({ uuid, verifier }).toString();
    while (true) {
        await delay(interval, undefined, { signal });
        const response = await request(poll, { signal, redirect: 'error', cache: 'no-store' });
        if (response.status === 404) {
            await response.body?.cancel();
            continue;
        }
        if (!response.ok) {
            await response.body?.cancel();
            throw new Error('Login request failed');
        }
        const { accessToken } = await session(response) as { accessToken?: unknown };
        if (typeof accessToken !== 'string' || !accessToken || /\s/.test(accessToken)) {
            throw new Error('Invalid session');
        }
        signal.throwIfAborted();
        return accessToken;
    }
}
