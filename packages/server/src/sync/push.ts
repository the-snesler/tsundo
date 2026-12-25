import { nextRev } from "../db/sequence.js";
import {
  equalDocs,
  type ReplicatedDoc,
  type SyncCollection,
} from "./collection.js";
import { emitChanges, type Change } from "./stream.js";
import { withCollectionWriteLock } from "./writeQueue.js";

export interface PushRow<TDoc> {
  newDocumentState: TDoc;
  assumedMasterState?: TDoc | null;
}

/**
 * Applies a batch of one user's changes. For each row we compare the real current
 * master state against what the client assumed; on mismatch we return the real
 * state as a conflict (RxDB resolves and re-pushes). Otherwise we assign a
 * server seq and upsert. The array of conflicting master documents is the
 * response RxDB expects.
 */
export async function push<TDoc extends ReplicatedDoc>(
  coll: SyncCollection<TDoc>,
  userId: string,
  rows: PushRow<TDoc>[],
): Promise<TDoc[]> {
  return withCollectionWriteLock(coll.name, async () => {
    const conflicts: TDoc[] = [];
    const written: Change[] = [];

    for (const row of rows) {
      const parsed = coll.parse(row.newDocumentState);
      const realMaster = await coll.fetchById(userId, parsed.id);

      if (!equalDocs(realMaster, row.assumedMasterState ?? null)) {
        if (realMaster) conflicts.push(realMaster);
        continue;
      }

      const doc = coll.prepare
        ? await coll.prepare(parsed, realMaster)
        : parsed;
      const seq = nextRev(coll.name);
      await coll.upsert(userId, doc, seq);
      written.push({ userId, doc, seq });
    }

    emitChanges(coll.name, written);
    return conflicts;
  });
}
