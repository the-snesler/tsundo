/**
 * Looks up every id concurrently (each upstream client's throttle queue
 * paces the calls) and keeps whatever succeeded, so one id that errors
 * (e.g. removed from TMDB) never discards the rest of a batch. `null`
 * results are upstream not-founds and are dropped. Throws the first error
 * only when every id failed, i.e. the source itself is unreachable.
 */
export async function fetchEach<T>(
  ids: readonly number[],
  fetchOne: (id: number) => Promise<T | null>,
): Promise<T[]> {
  const settled = await Promise.allSettled(ids.map((id) => fetchOne(id)));
  const found: T[] = [];
  const errors: unknown[] = [];
  for (const result of settled) {
    if (result.status === "rejected") errors.push(result.reason);
    else if (result.value !== null) found.push(result.value);
  }
  if (errors.length > 0 && errors.length === ids.length) throw errors[0];
  return found;
}
