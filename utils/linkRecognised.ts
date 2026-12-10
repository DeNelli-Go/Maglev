// What the Add a link field says it recognised, from the link alone (no network). Plain node can import this file.
import { recognisedCopy } from '../constants/copy.ts';
import { isPlaylistUrl } from './videoPlaylist.ts';
import { isMusicLink, isVideoLink, videoSiteName } from './videoSites.ts';

/** Sites whose pages are posts rather than videos. */
const POST_SITES = new Set(['Instagram', 'X', 'Reddit', 'Tumblr', 'LinkedIn']);

/** Google Docs, Sheets, Slides and Forms have no file behind the link; the engine names them, and so does the field. */
const GOOGLE_APPS: Record<string, string> = { document: 'Google Docs', spreadsheets: 'Google Sheets', presentation: 'Google Slides', forms: 'Google Forms' };

export type ShareKind = 'file' | 'folder' | 'not_a_file';

/** The parts of an http(s) link the share rule reads, or null. Hosts are lower case, with no port or trailing dot. */
function shareParts(url: string): { host: string; path: string; segs: string[]; query: string | null } | null {
  const m = /^(https?):\/\/([^/?#]*)([^?#]*)(?:\?([^#]*))?/i.exec(url.trim());
  if (!m) return null;
  const host = m[2].replace(/^.*@/, '').replace(/:\d*$/, '').toLowerCase().replace(/\.+$/, '');
  if (!host) return null;
  return { host, path: m[3], segs: m[3].split('/').filter(Boolean), query: m[4] ?? null };
}

function decodeForm(s: string): string {
  try {
    return decodeURIComponent(s.replace(/\+/g, ' '));
  } catch {
    return s;
  }
}

/** The first value of query field `name`, decoded as a form. */
function queryValue(query: string | null, name: string): string | null {
  if (query === null) return null;
  for (const pair of query.split('&')) {
    const at = pair.indexOf('=');
    if (decodeForm(at < 0 ? pair : pair.slice(0, at)) === name) return decodeForm(at < 0 ? '' : pair.slice(at + 1));
  }
  return null;
}

const driveIdOk = (id: string | null | undefined): boolean => !!id && id.length >= 10 && /^[A-Za-z0-9_-]+$/.test(id);
const keyOk = (k: string | null | undefined): boolean => !!k && /^[A-Za-z0-9]{6,}$/.test(k);

/**
 * What the engine takes a link for: a Google Drive, MediaFire or OneDrive file, a folder, a Google Docs file, or null
 * for any other link. A copy of native/maglev-core/src/http_dl/share_link.rs (`recognise`); this copy, the share card's
 * (ShareHosts.kt) and the engine's are all tested against native/maglev-core/src/http_dl/fixtures/share/recognise.txt.
 */
export function shareLinkKind(url: string): ShareKind | null {
  const p = shareParts(url);
  if (!p) return null;
  const first = p.segs[0] ?? '';
  if (p.host === 'drive.google.com' || p.host === 'docs.google.com' || p.host === 'drive.usercontent.google.com') {
    if (p.segs.includes('folders') || first === 'folderview' || first === 'embeddedfolderview') return 'folder';
    // An export, a sheet published as a file or a sheet's data address answers with the file itself: a plain link.
    const exported = p.segs.includes('export') || p.segs.includes('gviz') || (p.segs[p.segs.length - 1] === 'pub' && queryValue(p.query, 'output') !== null);
    if (p.host === 'docs.google.com' && !exported && Object.prototype.hasOwnProperty.call(GOOGLE_APPS, first)) return 'not_a_file';
    if (first === 'file') {
      const at = p.segs.indexOf('d');
      return at >= 0 && driveIdOk(p.segs[at + 1]) ? 'file' : null;
    }
    if (first === 'open' || first === 'uc' || first === 'download') return driveIdOk(queryValue(p.query, 'id')) ? 'file' : null;
    return null;
  }
  if (p.host === 'mediafire.com' || p.host === 'www.mediafire.com') {
    if (first === 'folder') return 'folder';
    if (['file', 'file_premium', 'download', 'view'].includes(first)) return keyOk(p.segs[1]) ? 'file' : null;
    return first === '' && keyOk(p.query?.split('&')[0]) ? 'file' : null;
  }
  if (p.host === '1drv.ms') return first === 'f' ? 'folder' : p.segs.length >= 2 ? 'file' : null;
  if (p.host === 'onedrive.live.com') {
    if (first === ':f:' || queryValue(p.query, 'id')?.toLowerCase() === 'root') return 'folder';
    const shared = first.startsWith(':') || ['download', 'redir', 'embed'].includes(first) || queryValue(p.query, 'resid') !== null;
    return shared ? 'file' : null;
  }
  if (p.host.endsWith('.sharepoint.com')) {
    if (!(first.length === 3 && first.startsWith(':') && first.endsWith(':'))) return null;
    return first === ':f:' ? 'folder' : 'file';
  }
  return null;
}

/** The site a share link is on, for the field's line ("Google Drive file", "OneDrive folder"). Null otherwise. */
function shareSite(url: string): { site: string; folder: boolean } | null {
  const kind = shareLinkKind(url);
  const p = kind ? shareParts(url) : null;
  if (!kind || !p) return null;
  const folder = kind === 'folder';
  if (p.host.includes('google.com')) {
    // A form is a page, not a file: the field names it only by its address.
    if (kind === 'not_a_file') return p.segs[0] === 'forms' ? null : { site: GOOGLE_APPS[p.segs[0]], folder };
    return { site: 'Google Drive', folder };
  }
  return { site: p.host.includes('mediafire') ? 'MediaFire' : 'OneDrive', folder };
}

function hostOf(url: string): string {
  const m = /^https?:\/\/(?:[^/?#@]*@)?([^/?#:]+)/i.exec(url);
  return m ? m[1].toLowerCase().replace(/\.$/, '').replace(/^(?:www|m|music)\./, '') : '';
}

/**
 * True for a Google Drive, MediaFire or OneDrive share link (a file or a folder). The engine reads these to the file
 * behind them, or ends on a SHARE_* code with its own words, so Add a link sends them down the file path and never to
 * the read for video, whatever the server answered.
 */
export function isCloudShareLink(text: string): boolean {
  return shareLinkKind(text ?? '') !== null;
}

/**
 * "YouTube video", "Instagram post", "JioSaavn song" (only a real song page) or "Link to example.com" for a web link; null for anything
 * else (empty, a magnet, half-typed text), so the field shows its usual help.
 */
export function recognisedLink(text: string): string | null {
  let u = (text ?? '').trim();
  if (!u || /\s/.test(u) || /^magnet:/i.test(u)) return null;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(u)) u = `https://${u}`;
  if (!/^https?:\/\//i.test(u)) return null;
  const host = hostOf(u);
  if (!/\.[a-z]{2,}$/i.test(host)) return null;
  const share = shareSite(u);
  if (share) return recognisedCopy.share(share.site, share.folder);
  if (isVideoLink(u)) {
    const site = videoSiteName(u);
    if (site && isMusicLink(u)) {
      const path = /^https?:\/\/[^/?#]+(\/[^?#]*)?/i.exec(u)?.[1] ?? '/';
      if (site === 'JioSaavn') {
        // JioSaavn pages are not all songs: name an artist or featured page for what it is, and any page that is none of
        // those, a song or an album or playlist, only by its address.
        if (isPlaylistUrl(u)) {
          if (/^\/artist\//.test(path)) return recognisedCopy.artist(site);
          if (/^\/featured\//.test(path)) return recognisedCopy.featured(site);
          return recognisedCopy.songs(site);
        }
        return /^\/(?:s\/)?song\//.test(path) ? recognisedCopy.song(site) : recognisedCopy.other(host);
      }
      return isPlaylistUrl(u) ? recognisedCopy.songs(site) : recognisedCopy.song(site);
    }
    if (site) return POST_SITES.has(site) ? recognisedCopy.post(site) : recognisedCopy.video(site);
  }
  return recognisedCopy.other(host);
}
