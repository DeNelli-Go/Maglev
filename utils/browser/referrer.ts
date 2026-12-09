/**
 * The Referer a new tab sends on its first load, like other browsers do for a link opened in a new tab or window.
 * Sites that hand a page off to a player host check it, and without it they redirect the tab elsewhere.
 *
 * It is the opener's address without the #fragment and without any sign-in details. Null (send nothing) when either
 * address is not http(s), and when the opener is https and the target is http: a Referer never leaks across a downgrade.
 * Callers use it only for tabs opened from a page, never for an address typed or opened from bookmarks or history.
 */
export function referrerFor(openerUrl: string | null | undefined, targetUrl: string | null | undefined): string | null {
  if (!openerUrl || !targetUrl) return null;
  let from: URL;
  let to: URL;
  try {
    from = new URL(openerUrl);
    to = new URL(targetUrl);
  } catch {
    return null;
  }
  const web = (u: URL) => u.protocol === 'http:' || u.protocol === 'https:';
  if (!web(from) || !web(to)) return null;
  if (from.protocol === 'https:' && to.protocol === 'http:') return null;
  from.hash = '';
  from.username = '';
  from.password = '';
  return from.href;
}
