/**
 * Background refreshes for stale-while-revalidate: routes answer with a
 * stale row at once and hand the upstream refetch to this queue.
 *
 * Each key refreshes at most once at a time. Without that, every Library
 * open while Goodreads (about a second per book) works through a backlog
 * would queue the same stale books again. A failed refresh is logged and
 * dropped; the stale row stays, so the next request that finds it stale
 * tries again.
 */
export class Revalidator {
  private readonly inFlight = new Map<string, Promise<void>>();

  /**
   * Runs `task` once for whichever of `items` aren't already refreshing
   * (by `keyOf`), passing just those. Never throws and never waits for it.
   */
  refresh<T>(
    label: string,
    items: readonly T[],
    keyOf: (item: T) => string,
    task: (items: T[]) => Promise<unknown>,
  ): void {
    const pending = items.filter((item) => !this.inFlight.has(keyOf(item)));
    if (pending.length === 0) return;
    const keys = pending.map(keyOf);
    const run = (async () => {
      try {
        await task(pending);
      } catch (error) {
        console.error(
          `[metadata] background refresh failed for ${label}:`,
          error instanceof Error ? error.message : error,
        );
      } finally {
        for (const key of keys) this.inFlight.delete(key);
      }
    })();
    for (const key of keys) this.inFlight.set(key, run);
  }

  /** Resolves once every refresh started so far has settled (for tests). */
  async idle(): Promise<void> {
    while (this.inFlight.size > 0) {
      await Promise.all(new Set(this.inFlight.values()));
    }
  }
}

/** The one queue every metadata route shares. */
export const metadataRevalidator = new Revalidator();
