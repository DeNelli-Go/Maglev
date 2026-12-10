/**
 * The playlist queues and link batches whose ended row Transfers has shown. On the next app run such a row is old news
 * and is cleared (see staleQueueIds); one the person never saw keeps its row, so a result that ended in the background
 * is never dismissed unseen. Only ids still in the list are kept, so the record stays small.
 */
import { kvGet, kvSet } from './kv.ts';

const KEY = 'maglev.transfers.seenQueues.v1';

let cache: ReadonlySet<string> | null = null;

/** The ids seen so far, as saved. A new set replaces this one on every change, so a copy held earlier never moves. */
export function seenQueues(): ReadonlySet<string> {
  if (cache) return cache;
  try {
    const raw = kvGet(KEY);
    const arr: unknown = raw ? JSON.parse(raw) : [];
    cache = new Set(Array.isArray(arr) ? arr.filter((x): x is string => typeof x === 'string') : []);
  } catch {
    cache = new Set();
  }
  return cache;
}

/** Adds [seen] and forgets every id that is no longer in [present]. Writes only when something changed. */
export function markSeenQueues(seen: readonly string[], present: ReadonlySet<string>): void {
  const cur = seenQueues();
  const next = new Set([...cur].filter((id) => present.has(id)));
  for (const id of seen) next.add(id);
  if (next.size === cur.size && [...next].every((id) => cur.has(id))) return;
  cache = next;
  kvSet(KEY, JSON.stringify([...next]));
}
