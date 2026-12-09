// Decides whether a DUPLICATE answer is about a row that is only waiting out its Undo window. Pure; plain node can import it.
import { linkKey } from './alreadyDownloaded.ts';

/** What a row waiting to be removed still says about where it came from. */
export interface PendingRow {
  id: string;
  urlDisplay?: string | null;
  pageUrl?: string | null;
}

/**
 * True when the DUPLICATE the engine gave is the row waiting for removal. With an id it is that id. Without one the
 * add input must be the pending row's own link (a torrent row carries no link, so only its id can match): a duplicate of some other, visible row must not end an
 * unrelated removal and take its Undo away.
 */
export function duplicateIsPendingRemoval(resId: string | undefined, source: string | null, pending: readonly PendingRow[]): boolean {
  if (resId) return pending.some((r) => r.id === resId);
  if (!source) return false;
  const key = linkKey(source);
  if (!key) return false;
  return pending.some((r) => (r.pageUrl && linkKey(r.pageUrl) === key) || (r.urlDisplay && linkKey(r.urlDisplay) === key));
}
