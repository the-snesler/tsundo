import { randomBytes } from "node:crypto";

/**
 * Short-lived values under unguessable keys, in this process's memory: a
 * restart only means that a sign-in under way must be started again. When
 * full, the oldest makes room.
 */
export class OneTimeStore<T> {
  readonly #entries = new Map<string, { value: T; expiresAt: number }>();

  constructor(private readonly options: { ttlMs: number; max: number }) {}

  add(value: T, key = randomBytes(32).toString("base64url")): string {
    const now = Date.now();
    // Oldest first, as all live equally long.
    for (const [old, { expiresAt }] of this.#entries) {
      if (expiresAt > now && this.#entries.size < this.options.max) break;
      this.#entries.delete(old);
    }
    this.#entries.set(key, { value, expiresAt: now + this.options.ttlMs });
    return key;
  }

  get(key: string): T | null {
    const entry = this.#entries.get(key);
    return entry && entry.expiresAt > Date.now() ? entry.value : null;
  }

  /** Returns the value for the last time. */
  take(key: string): T | null {
    const value = this.get(key);
    this.#entries.delete(key);
    return value;
  }
}
