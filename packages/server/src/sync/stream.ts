import type { Checkpoint } from "@tsundo/shared";
import { EventEmitter } from "node:events";

export interface SyncEvent {
  documents: unknown[];
  checkpoint: Checkpoint;
}

/** One stored document: whose it is, and the seq it was written at. */
export interface Change {
  userId: string;
  doc: unknown;
  seq: number;
}

/**
 * In-process fan-out from writers to open SSE connections. Single container,
 * single process, so an EventEmitter is all the pub/sub we need. Channels are
 * namespaced by collection and user, so a stream only ever receives its own
 * user's changes.
 */
const emitter = new EventEmitter();
emitter.setMaxListeners(0);

const channel = (collection: string, userId: string) =>
  `${collection}:${userId}`;

/**
 * Broadcasts a batch of writes, which may span users: each user gets one
 * event with only their own documents, checkpointed at their own latest seq.
 * This is the only way to emit, so no writer can mix users in an event.
 */
export function emitChanges(
  collection: string,
  changes: readonly Change[],
): void {
  const events = new Map<string, SyncEvent>();
  for (const { userId, doc, seq } of changes) {
    const event = events.get(userId);
    if (event) {
      event.documents.push(doc);
      event.checkpoint.seq = Math.max(event.checkpoint.seq, seq);
    } else events.set(userId, { documents: [doc], checkpoint: { seq } });
  }
  for (const [userId, event] of events)
    emitter.emit(channel(collection, userId), event);
}

/** Subscribe to one user's changes in a collection; returns an unsubscribe function. */
export function onChange(
  collection: string,
  userId: string,
  listener: (event: SyncEvent) => void,
): () => void {
  const name = channel(collection, userId);
  emitter.on(name, listener);
  return () => emitter.off(name, listener);
}
