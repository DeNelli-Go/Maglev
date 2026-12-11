export function safeDecodeHost(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

export function hostOf(url: string): string {
  const m = /^[a-z]+:\/\/(?:[^/?#@]*@)?(\[[^\]]*\]|[^/?#:]+)/i.exec(url);
  return m ? m[1].toLowerCase().replace(/^\[|\]$/g, '') : '';
}

export function ipv4Bytes(h: string): number[] | null {
  const parts = h.split('.');
  if (parts.length > 4) return null;
  const nums: number[] = [];
  for (const p of parts) {
    if (/^0x[0-9a-f]*$/i.test(p)) nums.push(p.length === 2 ? 0 : parseInt(p.slice(2), 16));
    else if (/^0[0-7]+$/.test(p)) nums.push(parseInt(p, 8));
    else if (/^(?:0|[1-9]\d*)$/.test(p)) nums.push(Number(p));
    else return null;
  }
  const last = nums.pop() as number;
  if (nums.some((n) => n > 255) || last >= 256 ** (4 - nums.length)) return null;
  let value = last;
  nums.forEach((n, i) => {
    value += n * 256 ** (3 - i);
  });
  return [Math.floor(value / 16777216) % 256, Math.floor(value / 65536) % 256, Math.floor(value / 256) % 256, value % 256];
}

export function ipv6Groups(h: string): number[] | null {
  let s = h.split('%')[0];
  const tail = s.slice(s.lastIndexOf(':') + 1);
  if (tail.includes('.')) {
    const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(tail);
    if (!m) return null;
    const o = m.slice(1).map(Number);
    if (o.some((n) => n > 255)) return null;
    s = `${s.slice(0, s.length - tail.length)}${((o[0] << 8) | o[1]).toString(16)}:${((o[2] << 8) | o[3]).toString(16)}`;
  }
  const halves = s.split('::');
  if (halves.length > 2) return null;
  const read = (x: string) => (x ? x.split(':') : []);
  const head = read(halves[0]);
  const rest = halves.length === 2 ? read(halves[1]) : [];
  const all = [...head, ...rest];
  if (!all.every((g) => /^[0-9a-f]{1,4}$/i.test(g))) return null;
  if (halves.length === 1 ? all.length !== 8 : all.length > 7) return null;
  const zeros = new Array(8 - all.length).fill('0');
  return [...head, ...(halves.length === 2 ? zeros : []), ...rest].map((g) => parseInt(g, 16));
}

export function isLocalIpv4(o: readonly number[]): boolean {
  const [a, b] = o;
  return a === 10 || a === 127 || a === 0 || a >= 224 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

export function isPrivateIpv4(o: readonly number[]): boolean {
  const [a, b] = o;
  return a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

export function isLocalIpv6(g: readonly number[]): boolean {
  const v4 = [g[6] >> 8, g[6] & 255, g[7] >> 8, g[7] & 255];
  if (g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff) return isLocalIpv4(v4);
  if (g[0] === 0x64 && g[1] === 0xff9b && g.slice(2, 6).every((x) => x === 0)) return isLocalIpv4(v4);
  if (g.slice(0, 7).every((x) => x === 0) && g[7] <= 1) return true;
  return (g[0] & 0xffc0) === 0xfe80 || (g[0] & 0xfe00) === 0xfc00 || (g[0] & 0xff00) === 0xff00;
}

function normalizeHost(host: string): string {
  const decoded = safeDecodeHost(host).toLowerCase().replace(/^\[|\]$/g, '');
  let h = decoded;
  try {
    h = decoded.normalize('NFKC');
  } catch {
    h = decoded;
  }
  return h.replace(/[\u3002\uff0e\uff61]/g, '.').replace(/\.+$/, '');
}

function localName(h: string): boolean {
  return h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.lan') || h.endsWith('.home.arpa') || h.endsWith('.localdomain');
}

function addressBytes(h: string): number[] | null {
  const last = h.slice(h.lastIndexOf('.') + 1);
  return /^(?:\d+|0x[0-9a-f]*)$/i.test(last) ? ipv4Bytes(h) : null;
}

export function isOwnNetworkHost(host: string): boolean {
  const h = normalizeHost(host);
  if (!h) return false;
  if (localName(h)) return true;
  if (h.includes(':')) {
    const g = ipv6Groups(h);
    return g ? isLocalIpv6(g) : false;
  }
  const o = addressBytes(h);
  if (o) return isLocalIpv4(o);
  return !h.includes('.');
}

export function isPrivateHostName(host: string): boolean {
  const h = normalizeHost(host);
  if (!h) return false;
  if (h === 'localhost') return true;
  if (h.includes(':')) {
    const g = ipv6Groups(h);
    if (!g) return false;
    const loopback = g.slice(0, 7).every((x) => x === 0) && g[7] === 1;
    return loopback || (g[0] & 0xfe00) === 0xfc00;
  }
  const o = addressBytes(h);
  return o ? isPrivateIpv4(o) : false;
}

export function isIpAddressHost(h: string): boolean {
  if (h.includes(':')) return ipv6Groups(h) !== null;
  return ipv4Bytes(h) !== null;
}
