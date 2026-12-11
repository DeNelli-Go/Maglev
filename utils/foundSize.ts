/**
 * Sizes for the files the browser finds. Runs in JS, with no native change: the view leaves
 * `size` null when the page gave none. Direct files: HEAD, then a one-byte ranged GET. Streams: the engine's
 * probeStream gives an estimate. Anything unknown stays null and the UI shows an em dash.
 */
import type { StreamVariant } from '../modules/maglev-engine/src/MaglevEngine.types';

/** How long one size request may take before it counts as unknown. */
export const PROBE_TIMEOUT_MS = 6000;
/** How many size requests run at once. */
export const PROBE_CONCURRENCY = 3;
const CACHE_LIMIT = 600;

/** A label inet_aton reads as a number: decimal, octal with a leading 0, or hex with a leading 0x. */
const NUMERIC_LABEL = /^(?:0[xX][0-9a-fA-F]+|[0-9]+)$/;

/** The four bytes of a dotted IPv4 address written in any base, or null when the host is not one. */
function ipv4Bytes(host: string): number[] | null {
  const labels = host.split('.');
  if (labels.length !== 4 || !labels.every((label) => NUMERIC_LABEL.test(label))) return null;
  const bytes = labels.map((label) =>
    /^0[xX]/.test(label) ? parseInt(label.slice(2), 16) : label.length > 1 && label.startsWith('0') ? parseInt(label, 8) : parseInt(label, 10),
  );
  return bytes.every((byte) => Number.isInteger(byte) && byte >= 0 && byte <= 255) ? bytes : null;
}

/** An address in the user's own network: loopback, private, link-local, CGNAT or "this network". */
function isLocalIpv4([a, b]: number[]): boolean {
  return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
}

/** A host made of numbers only in a form inet_aton still reads as an address: 2130706433, 127.1, 0x7f000001. */
function isNumericHost(host: string): boolean {
  return host.split('.').every((label) => NUMERIC_LABEL.test(label));
}

/** Only http(s) to a public host. A page must not make the app poke at the user's own network. */
export function isProbeable(url: string): boolean {
  const m = /^https?:\/\/(?:[^/?#@]*@)?(\[[^\]]+\]|[^/?#:]+)/i.exec(url);
  if (!m) return false;
  // A trailing dot is the same name: "localhost." is "localhost".
  const host = m[1].toLowerCase().replace(/\.+$/, '');
  if (host.startsWith('[')) return false;
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.lan') || host.endsWith('.internal')) return false;
  const ip = ipv4Bytes(host);
  if (ip) return !isLocalIpv4(ip);
  // Numbers only but not four dotted bytes: a shorthand or an overflowed address, never a site.
  if (isNumericHost(host)) return false;
  return host.includes('.');
}

type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; signal: AbortSignal }) => Promise<{
  ok: boolean;
  status: number;
  headers: { get(name: string): string | null };
}>;

const positive = (v: string | null | undefined): number | null => {
  if (v == null) return null;
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
};

/** Content-Length from a HEAD request, else the total in Content-Range of a `bytes=0-0` GET. Null when unknown. */
export async function fetchContentLength(
  url: string,
  headers: Record<string, string>,
  fetchImpl: FetchLike = fetch as unknown as FetchLike,
  timeoutMs: number = PROBE_TIMEOUT_MS,
): Promise<number | null> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    try {
      const head = await fetchImpl(url, { method: 'HEAD', headers, signal: ctl.signal });
      if (head.ok) {
        const n = positive(head.headers.get('content-length'));
        if (n != null) return n;
      }
    } catch {
      if (ctl.signal.aborted) return null;
    }
    const res = await fetchImpl(url, { method: 'GET', headers: { ...headers, Range: 'bytes=0-0' }, signal: ctl.signal });
    if (res.status === 206) return positive(/\/(\d+)\s*$/.exec(res.headers.get('content-range') ?? '')?.[1]);
    // A 200 ignored the range: its Content-Length is the whole file.
    return res.ok ? positive(res.headers.get('content-length')) : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    ctl.abort();
  }
}

/** The biggest quality's estimated size and height from a stream probe, or null when the manifest has no estimate. */
export function streamEstimate(variants: readonly Pick<StreamVariant, 'estBytes' | 'height'>[]): { bytes: number; height: number | null } | null {
  let best: { bytes: number; height: number | null } | null = null;
  for (const v of variants) {
    if (v.estBytes == null || !(v.estBytes > 0)) continue;
    if (!best || v.estBytes > best.bytes) best = { bytes: v.estBytes, height: v.height ?? null };
  }
  return best;
}

export interface SizeProber {
  /** Runs `task` for `key` once: later calls share its answer, cached for good (an unknown answer too). */
  run<T>(key: string, task: () => Promise<T>): Promise<T>;
  /** The cached answer, or undefined when `run` has not finished for this key. */
  peek<T>(key: string): T | undefined;
}

/** Limits how many size tasks run at once, gives up on slow ones, and remembers answers per key. */
export function createSizeProber({ concurrency = PROBE_CONCURRENCY, timeoutMs = PROBE_TIMEOUT_MS * 2 }: { concurrency?: number; timeoutMs?: number } = {}): SizeProber {
  const cache = new Map<string, unknown>();
  const inflight = new Map<string, Promise<unknown>>();
  const waiting: (() => void)[] = [];
  let active = 0;

  const acquire = () =>
    new Promise<void>((resolve) => {
      if (active < concurrency) {
        active++;
        resolve();
      } else waiting.push(() => { active++; resolve(); });
    });
  const release = () => {
    active--;
    waiting.shift()?.();
  };

  return {
    peek: <T,>(key: string) => cache.get(key) as T | undefined,
    run<T>(key: string, task: () => Promise<T>): Promise<T> {
      if (cache.has(key)) return Promise.resolve(cache.get(key) as T);
      const open = inflight.get(key);
      if (open) return open as Promise<T>;
      const p = (async () => {
        await acquire();
        try {
          const value = await Promise.race([task(), new Promise<null>((r) => setTimeout(() => r(null), timeoutMs))]);
          if (cache.size >= CACHE_LIMIT) cache.delete(cache.keys().next().value as string);
          cache.set(key, value);
          return value as T;
        } catch {
          cache.set(key, null);
          return null as T;
        } finally {
          release();
          inflight.delete(key);
        }
      })();
      inflight.set(key, p);
      return p;
    },
  };
}
