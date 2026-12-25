import type { Checkpoint } from "@tsundo/shared";
import type { RxCollection, RxReplicationPullStreamItem } from "rxdb";
import { replicateRxCollection } from "rxdb/plugins/replication";
import { Subject } from "rxjs";
import { authFetch } from "../auth";
import type { UserSession } from "../session";
import { databaseName } from "../userScope";

/** The part of a database replication needs. */
interface ReplicatedDatabase {
  readonly name: string;
  readonly library_items: unknown;
}

/** Ends the running replication; there is at most one. */
let stopCurrent: (() => void) | null = null;
/** Settles once every earlier replication has let go of its local state. */
let released: Promise<unknown> = Promise.resolve();

export function stopReplication(): void {
  stopCurrent?.();
}

/**
 * Syncs a user's database with the server until stopped, by the returned
 * function or by the next call.
 *
 * It is bound to one session for life. The database must be the session's own,
 * every request carries that session's token rather than the tab's current one,
 * and names its user, whom the server checks against the token. So whoever signs
 * in meanwhile, here or in another tab, a user's rows can only ever reach that
 * user's account.
 */
export function startReplication(
  db: ReplicatedDatabase,
  session: UserSession,
): () => void {
  if (db.name !== databaseName(session.userId))
    throw new Error("Refusing to sync a database with another user's session");
  stopReplication();

  let stopped = false;
  let running: { close(): Promise<unknown> } | null = null;
  const started = released.then(() => {
    if (!stopped)
      running = replicateCollection(
        db.library_items as RxCollection<object>,
        "library_items",
        session,
      );
  });
  const stop = () => {
    if (stopped) return;
    stopped = true;
    if (stopCurrent === stop) stopCurrent = null;
    // Closed right away when running; a pending start sees `stopped`.
    const closed = running?.close();
    released = started.then(() => closed).catch(() => {});
  };
  stopCurrent = stop;
  return stop;
}

/**
 * Wires a collection to the server's pull/push/stream endpoints under
 * `/api/sync/<name>/*`:
 * - pull.handler fetches changes since the last checkpoint.
 * - pull.stream$ is fed by an SSE connection so a second instance updates live.
 * - push.handler ships local changes and returns any conflicts.
 *
 * The same protocol drives every collection — only the `name` (route segment
 * + replication identifier) differs.
 */
function replicateCollection<TDoc>(
  collection: RxCollection<TDoc>,
  name: string,
  session: UserSession,
): { close(): Promise<unknown> } {
  const url = (route: string, params: Record<string, string> = {}) =>
    `/api/sync/${name}/${route}?${new URLSearchParams({ user: session.userId, ...params })}`;
  const post = async (route: string, body: unknown) => {
    const res = await authFetch(
      url(route),
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      },
      session,
    );
    if (!res.ok) throw new Error(`${route} failed: ${res.status}`);
    return res.json();
  };

  type PullStreamItem = RxReplicationPullStreamItem<TDoc, Checkpoint>;
  const pullStream$ = new Subject<PullStreamItem>();

  // EventSource cannot set headers, hence the token in the URL.
  const events = new EventSource(url("stream", { token: session.token }));
  events.onmessage = (event) => {
    if (!event.data) return;
    pullStream$.next(JSON.parse(event.data) as PullStreamItem);
  };
  events.onerror = () => {
    // Connection dropped/reconnecting — tell RxDB to resync from its checkpoint.
    pullStream$.next("RESYNC");
  };

  const state = replicateRxCollection<TDoc, Checkpoint>({
    collection,
    replicationIdentifier: `tsundo-${name}-http`,
    live: true,
    retryTime: 5000,
    pull: {
      handler: (checkpoint, batchSize) =>
        post("pull", { checkpoint: checkpoint ?? null, batchSize }),
      stream$: pullStream$.asObservable(),
    },
    push: { handler: (rows) => post("push", rows) },
  });
  return {
    close() {
      events.close();
      return state.cancel();
    },
  };
}
