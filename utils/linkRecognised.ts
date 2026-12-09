// What the Add a link field says it recognised, from the link alone (no network). Plain node can import this file.
import { recognisedCopy } from '../constants/copy.ts';
import { isPlaylistUrl } from './videoPlaylist.ts';
import { isMusicLink, isVideoLink, videoSiteName } from './videoSites.ts';

/** Sites whose pages are posts rather than videos. */
const POST_SITES = new Set(['Instagram', 'X', 'Reddit', 'Tumblr', 'LinkedIn']);

/**
 * A Google Drive, MediaFire or OneDrive share link, which the engine reads to the file behind it
 * (native/maglev-core/src/http_dl/share_link.rs decides; this only names the site for the field). Null otherwise.
 */
/** Google Docs, Sheets and Slides have no file behind the link; the engine names them, and so does the field. */
const GOOGLE_APPS: Record<string, string> = { document: 'Google Docs', spreadsheets: 'Google Sheets', presentation: 'Google Slides' };

function shareSite(url: string, host: string): { site: string; folder: boolean } | null {
  const path = (/^https?:\/\/[^/?#]*([^?#]*)/i.exec(url)?.[1] ?? '').toLowerCase();
  if (host === 'drive.google.com' || host === 'drive.usercontent.google.com' || host === 'docs.google.com') {
    if (/\/folders\/|^\/(?:embedded)?folderview/.test(path)) return { site: 'Google Drive', folder: true };
    // An export or a sheet published as a file answers with the file itself, so it stays a plain link.
    const exported = /\/export(?:\/|$)/.test(path) || (/\/pub$/.test(path) && /[?&]output=/i.test(url));
    const app = host === 'docs.google.com' && !exported ? /^\/(document|spreadsheets|presentation)(?:\/|$)/.exec(path)?.[1] : undefined;
    if (app) return { site: GOOGLE_APPS[app], folder: false };
    return /^\/(?:file\/|open|uc|download)/.test(path) ? { site: 'Google Drive', folder: false } : null;
  }
  if (host === 'mediafire.com') {
    if (path.startsWith('/folder/')) return { site: 'MediaFire', folder: true };
    return /^\/(?:file|file_premium|download|view)\/[a-z0-9]{6,}/.test(path) || /^https?:\/\/[^/?#]*\/?\?[a-z0-9]{6,}/i.test(url) ? { site: 'MediaFire', folder: false } : null;
  }
  if (host === '1drv.ms') return { site: 'OneDrive', folder: path.startsWith('/f/') };
  if (host === 'onedrive.live.com' || host.endsWith('.sharepoint.com')) {
    // `?id=root` is the folder view of a whole OneDrive.
    if (path.startsWith('/:f:/') || (host === 'onedrive.live.com' && /[?&]id=root(?:[&#]|$)/i.test(url))) return { site: 'OneDrive', folder: true };
    const shared = /^\/:[a-z]:\//.test(path) || (host === 'onedrive.live.com' && (/^\/(?:download|redir|embed)\b/.test(path) || /[?&]resid=/i.test(url)));
    return shared ? { site: 'OneDrive', folder: false } : null;
  }
  return null;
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
  const u = (text ?? '').trim();
  if (!/^https?:\/\//i.test(u)) return false;
  return shareSite(u, hostOf(u)) !== null;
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
  const share = shareSite(u, host);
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
