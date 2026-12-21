/** One live 2025-11-25 session. */
export interface Session {
  handle(req: Request): Promise<Response>;
  close(): Promise<void>;
  /** True when the client declared the skills extension at initialize. */
  extClient: boolean;
  /** Normalized MCP clientInfo.name from initialize, or "unknown". */
  clientName: string;
}

export interface SessionStoreOptions {
  ttlMs: number;
  maxSessions: number;
  sweepMs: number;
  now?: () => number;
}

/**
 * Sessions for stateful (2025-11-25) clients. Sliding TTL: every request renews it. A capped
 * number of sessions may exist, and an unref'd timer drops the idle ones.
 */
export class SessionStore {
  readonly #sessions = new Map<string, { session: Session; lastSeen: number }>();
  #pending = 0;
  #timer: NodeJS.Timeout | undefined;
  readonly #now: () => number;

  constructor(private readonly opts: SessionStoreOptions) {
    this.#now = opts.now ?? Date.now;
  }

  get size(): number {
    return this.#sessions.size;
  }

  start(): void {
    if (this.#timer) return;
    this.#timer = setInterval(() => void this.sweep(), this.opts.sweepMs);
    this.#timer.unref();
  }

  async stop(): Promise<void> {
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = undefined;
    await Promise.all([...this.#sessions.keys()].map((id) => this.remove(id)));
  }

  /** Live session, or undefined when unknown or expired (an expired one is closed now). Renews the TTL. */
  get(id: string): Session | undefined {
    const e = this.#sessions.get(id);
    if (!e) return undefined;
    if (this.#now() - e.lastSeen > this.opts.ttlMs) {
      void this.remove(id); // removes from the map synchronously
      return undefined;
    }
    e.lastSeen = this.#now();
    return e.session;
  }

  /** Claim room for one new session. False when the cap is reached (after dropping expired ones). */
  reserve(): boolean {
    if (this.#sessions.size + this.#pending >= this.opts.maxSessions) void this.sweep(); // map entries drop synchronously
    if (this.#sessions.size + this.#pending >= this.opts.maxSessions) return false;
    this.#pending += 1;
    return true;
  }

  /** Give back a reservation that never became a session. */
  release(): void {
    this.#pending = Math.max(0, this.#pending - 1);
  }

  /** Turn a reservation into a live session. */
  add(id: string, session: Session): void {
    this.release();
    this.#sessions.set(id, { session, lastSeen: this.#now() });
  }

  /** Forget a session whose transport already closed. */
  forget(id: string): void {
    this.#sessions.delete(id);
  }

  /** Forget and close. Safe to call twice. */
  async remove(id: string): Promise<void> {
    const e = this.#sessions.get(id);
    if (!e) return;
    this.#sessions.delete(id);
    try {
      await e.session.close();
    } catch {
      /* already closed */
    }
  }

  /** Close every session idle for longer than the TTL. Returns how many were dropped. */
  sweep(): Promise<number> {
    const cutoff = this.#now() - this.opts.ttlMs;
    const stale = [...this.#sessions].filter(([, e]) => e.lastSeen < cutoff).map(([id]) => id);
    const closing = stale.map((id) => this.remove(id)); // each remove() deletes from the map before its first await
    return Promise.all(closing).then(() => stale.length);
  }
}
