/**
 * The Referer a new tab sends on its first load, like other browsers do for a link opened in a new tab or window.
 * Sites that hand a page off to a player host check it, and without it they redirect the tab elsewhere.
 *
 * It follows the browsers' default policy (strict-origin-when-cross-origin): the same site gets the opener's full
 * address without the #fragment and any sign-in details, another site gets only the origin ("https://a.com/"), and a
 * move from https to http gets nothing. Null (send nothing) also when either address is not http(s).
 *
 * Not covered: WebView does not tell the app that a link or window.open asked for noreferrer, nor the opener page's
 * own referrer policy, so a page that opts out of the Referer still gets this one. Callers use it only for tabs opened
 * from a page, never for an address typed or opened from bookmarks or history.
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
  if (from.origin !== to.origin) return from.origin + '/';
  from.hash = '';
  from.username = '';
  from.password = '';
  return from.href;
}
