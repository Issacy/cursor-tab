import { createHash } from 'node:crypto';
import { connect, type ClientHttp2Session } from 'node:http2';

type Entry = {
    client: ClientHttp2Session;
    users: number;
    idle?: ReturnType<typeof setTimeout>;
};

// One pool per activation. GOAWAY retires the session without interrupting accepted streams.
export class Connections {
    private current?: Entry;
    private readonly sessions = new Set<Entry>();
    private identity?: string;
    private disposed = false;

    acquire(token: string) {
        if (this.disposed) throw new Error('Extension disposed');
        const identity = createHash('sha256').update(token).digest('hex');
        if (identity !== this.identity) {
            this.reset();
            this.identity = identity;
        }
        let entry = this.current;
        const reused = !!entry && !entry.client.closed && !entry.client.destroyed;
        if (!entry || !reused) {
            const client = connect('https://api2.cursor.sh');
            const opened = { client, users: 0 };
            this.sessions.add(opened);
            entry = this.current = opened;
            client.on('error', () => this.drop(opened));
            client.once('close', () => this.forget(opened));
            client.once('goaway', () => {
                if (this.current === opened) this.current = undefined;
                if (!opened.users) this.drop(opened);
            });
        }
        const lease = entry;
        clearTimeout(lease.idle);
        lease.users++;
        return {
            client: lease.client, reused,
            release: () => {
                if (--lease.users || !this.sessions.has(lease)) return;
                if (lease !== this.current || lease.client.closed || lease.client.destroyed) this.drop(lease);
                else lease.idle = setTimeout(() => this.drop(lease), 30_000).unref();
            }
        };
    }

    private forget(entry: Entry) {
        clearTimeout(entry.idle);
        if (this.current === entry) this.current = undefined;
        this.sessions.delete(entry);
    }

    private drop(entry: Entry) {
        if (!this.sessions.has(entry)) return;
        this.forget(entry);
        entry.client.destroy();
    }

    reset() {
        for (const entry of this.sessions) this.drop(entry);
        this.identity = undefined;
    }

    dispose() {
        this.disposed = true;
        this.reset();
    }
}
