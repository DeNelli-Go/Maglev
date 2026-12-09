// What the Add a link field says it recognised, from the link alone (no network). Plain node can import this file.
import { recognisedCopy } from '../constants/copy.ts';
import { isPlaylistUrl } from './videoPlaylist.ts';
import { isMusicLink, isVideoLink, videoSiteName } from './videoSites.ts';

/** Sites whose pages are posts rather than videos. */
const POST_SITES = new Set(['Instagram', 'X', 'Reddit', 'Tumblr', 'LinkedIn']);

function hostOf(url: string): string {
  const m = /^https?:\/\/(?:[^/?#@]*@)?([^/?#:]+)/i.exec(url);
  return m ? m[1].toLowerCase().replace(/\.$/, '').replace(/^(?:www|m|music)\./, '') : '';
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
