// Thin fetch wrapper: generic User-Agent, no cookies, Cloudflare/blocked detection.
// Exception: a host the user passed a Cloudflare check on gets the WebView's
// User-Agent and the shared cookie jar (credentials 'include'), for that host only.

import { hostOf, isCloudflareChallenge } from './challenge.ts';
import { clearanceFor, dropClearance } from './clearance.ts';
import { decodeWindows1251, isWindows1251 } from './charset.ts';

export const APP_VERSION = '0.1.0';
export const USER_AGENT = `Maglev/${APP_VERSION} (Android)`;

export type ProviderErrorKind = 'network' | 'http' | 'blocked' | 'challenge' | 'parse' | 'timeout' | 'cancelled';

export class ProviderError extends Error {
  kind: ProviderErrorKind;
  status?: number;
  /** True when trying the next mirror makes sense (network error or 5xx). */
  retryable: boolean;
  constructor(kind: ProviderErrorKind, message: string, status?: number) {
    super(message);
    this.name = 'ProviderError';
    this.kind = kind;
    this.status = status;
    this.retryable = kind === 'network' || (kind === 'http' && (status ?? 0) >= 500);
  }
}

export interface HttpOptions {
  signal: AbortSignal;
  accept: string;
  method?: 'GET' | 'POST';
  body?: string;
  contentType?: string;
  /** Extra request headers (for example X-Requested-With). */
  headers?: Record<string, string>;
  /** True when the request carries a key the user entered for this source (a user-added Torznab source). */
  hasApiKey?: boolean;
}

/** The plain notice for a source that answered a search with a refusal (a 401/403 that is no bot check). */
export const REFUSED_MESSAGE = 'This source refused the search';
/** A 401 from a user-added source that was sent an API key: the key is the likely cause, so the notice says so. */
export const API_KEY_REFUSED_MESSAGE = 'This source refused the search. Check its API key.';

/** Words a bot-check page carries (DDoS-Guard, Cloudflare, captcha walls). A plain maintenance page has none. */
const BOT_CHECK_MARKERS = /ddos-guard|ddos guard|cloudflare|cf-chl|challenge-platform|just a moment|checking your browser|captcha|attention required|enable javascript and cookies|sucuri|verify you are human/i;

export async function httpText(url: string, opts: HttpOptions): Promise<string> {
  const cleared = clearanceFor(url);
  const headers: Record<string, string> = { ...opts.headers, 'User-Agent': cleared?.userAgent ?? USER_AGENT, Accept: opts.accept };
  if (opts.contentType) headers['Content-Type'] = opts.contentType;
  let res: Response;
  try {
    res = await fetch(url, {
      method: opts.method ?? 'GET',
      signal: opts.signal,
      headers,
      body: opts.body,
      credentials: cleared ? 'include' : 'omit',
    });
  } catch (e) {
    if (opts.signal.aborted) throw new ProviderError('cancelled', 'Cancelled');
    throw new ProviderError('network', e instanceof Error ? e.message : 'Network error');
  }
  const type = res.headers.get('content-type') ?? '';
  let text: string;
  try {
    // fetch().text() always reads UTF-8; some Cyrillic sites still answer in windows-1251.
    text = isWindows1251(type) ? decodeWindows1251(new Uint8Array(await res.arrayBuffer())) : await res.text();
  } catch (e) {
    if (opts.signal.aborted) throw new ProviderError('cancelled', 'Cancelled');
    throw new ProviderError('network', e instanceof Error ? e.message : 'Network error');
  }
  if (isCloudflareChallenge(res.status, res.headers, text)) {
    // A cleared host that is challenged again has lost its clearance: the chip must come back.
    if (cleared) dropClearance(hostOf(url));
    throw new ProviderError('challenge', 'Needs a quick check', res.status);
  }
  const isHtml = /html/i.test(type) || /^\s*<(!doctype|html)/i.test(text);
  const botCheck = isHtml && BOT_CHECK_MARKERS.test(text);
  // A 401/403 is a refusal whatever its body: say so in plain words instead of "HTTP 403". Only a page that
  // shows a bot check (and is no Cloudflare check Maglev can open, caught above) reads as one.
  if (res.status === 401 || res.status === 403) {
    const refused = res.status === 401 && opts.hasApiKey ? API_KEY_REFUSED_MESSAGE : REFUSED_MESSAGE;
    throw new ProviderError('blocked', botCheck ? 'Blocked by a bot check' : refused, res.status);
  }
  if (res.status === 503 && botCheck) throw new ProviderError('blocked', 'Blocked by a bot check', res.status);
  // A 502/503/504 without bot-check markers is the site being down (a maintenance page), not a bot check.
  if (res.status === 502 || res.status === 503 || res.status === 504) {
    throw new ProviderError('http', res.status === 503 ? 'Down for maintenance' : 'Not answering right now', res.status);
  }
  if (!res.ok) throw new ProviderError('http', `HTTP ${res.status}`, res.status);
  return text;
}

export function parseJson(body: string): any {
  try {
    return JSON.parse(body);
  } catch {
    // An HTML page where JSON was asked for: a bot check, or a page that is not the search at all (a source whose
    // address now redirects to a "we moved" page). Only the first is a bot check.
    if (/^\s*<(!doctype|html)/i.test(body)) {
      throw new ProviderError('blocked', BOT_CHECK_MARKERS.test(body) ? 'Blocked by a bot check' : REFUSED_MESSAGE);
    }
    throw new ProviderError('parse', 'Unexpected response');
  }
}

export function joinUrl(base: string, path: string): string {
  return base.replace(/\/+$/, '') + path;
}
