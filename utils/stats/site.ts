/**
 * The site name Stats keeps for a download: the host and nothing else. No path, query, title or search words ever get here.
 * Hosts that only mean something on one network or device come back null, so a file from a home server never becomes a stat.
 */

import { isIpAddressHost, isOwnNetworkHost } from '../ownNetwork.ts';

const MAX_HOST = 253;
const LOCAL_SUFFIXES = ['.local', '.lan', '.home', '.internal', '.localhost'];

/**
 * The host of an address, lowercased, without user name, port, one leading `www.` or `m.`, or a trailing dot.
 * Null when there is no host or it only means something on one network or device.
 */
export function siteHost(url: string | null | undefined): string | null {
  if (typeof url !== 'string') return null;
  const m = /^[a-z][a-z0-9+.-]*:\/\/([^/?#]*)/i.exec(url.trim());
  if (!m) return null;
  let host = m[1];
  const at = host.lastIndexOf('@');
  if (at >= 0) host = host.slice(at + 1);
  if (host.startsWith('[')) {
    const end = host.indexOf(']');
    host = end < 0 ? '' : host.slice(1, end);
  } else {
    const colon = host.indexOf(':');
    if (colon >= 0) host = host.slice(0, colon);
  }
  host = host.toLowerCase().replace(/\.+$/, '');
  if (!host) return null;
  if (!isIpAddressHost(host)) host = host.replace(/^(?:www|m)\./, '');
  if (!host) return null;
  if (isOwnNetworkHost(host)) return null;
  if (!isIpAddressHost(host)) {
    if (!host.includes('.')) return null;
    if (LOCAL_SUFFIXES.some((s) => host.endsWith(s))) return null;
  }
  return host.slice(0, MAX_HOST);
}
