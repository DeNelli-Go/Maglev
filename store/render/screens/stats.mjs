// Stats, Overview: the real screen's top (app/stats.tsx, components/stats/OverviewSection.tsx and PixelCity.tsx) at the
// moment the opening run has ended. The numbers come from the app's own stats code (utils/stats) fed a few weeks of
// finished downloads from data.json, so every figure, label and building height is what the app would draw for them.
import { icon, inline, look as lookOf, markSvg, loadApp } from '../lib/app.mjs';
import { statusBar, gesture, header, esc } from '../lib/page.mjs';

const [I, F, T, D_, S, P, TM, INK, MP] = await loadApp([
  'utils/stats/insights.ts', 'utils/stats/format.ts', 'utils/stats/time.ts', 'utils/stats/delight.ts', 'utils/stats/slice.ts',
  'utils/stats/parts.ts', 'components/stats/trainMath.ts', 'components/stats/ink.ts', 'components/brand/markPaths.ts',
]);
const C = (await loadApp(['constants/copy.ts']))[0].statsCopy;

// components/stats/PixelCity.tsx scene constants; inline() fails the render if the app changes them.
const PC = 'components/stats/PixelCity.tsx';
inline(PC, 'const H = 78;'); inline(PC, 'const BASE = 62;'); inline(PC, 'const RAIL_Y = 75;'); inline(PC, 'const TRAIN_H = 8;');
inline(PC, 'const DESIGN_W = 163;'); inline(PC, 'const WAGON_CAP = 6;');
const H = 78, BASE = 62, RAIL_Y = 75, TRAIN_H = 8, DESIGN_W = 163, WAGON_CAP = 6;
const VS = 44 / TRAIN_H;
const BODYC = (71.5 - 10) / VS;
const TRAIN_TOP = RAIL_Y - (83.25 - 42) / VS;
const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

// components/stats/pixels.tsx
const rectD = (x, y, w, h) => (w > 0 && h > 0 ? 'M' + x + ' ' + y + 'h' + w + 'v' + h + 'h' + -w + 'z' : '');
const frameD = (x, y, w, h) => rectD(x, y, w, 1) + rectD(x, y + h - 1, w, 1) + rectD(x, y + 1, 1, h - 2) + rectD(x + w - 1, y + 1, 1, h - 2);
inline('components/stats/pixels.tsx', "moon: ['..XXX...', '.XX...*.', 'XX......', 'XX...*..', 'XX......', 'XX......', '.XX.....', '..XXX...']");
inline('components/stats/pixels.tsx', "sun: ['...XX...', '.X....X.', '..XXXX..', 'X.XXXX.X', 'X.XXXX.X', '..XXXX..', '.X....X.', '...XX...']");
const SPRITES = {
  moon: ['..XXX...', '.XX...*.', 'XX......', 'XX...*..', 'XX......', 'XX......', '.XX.....', '..XXX...'],
  sun: ['...XX...', '.X....X.', '..XXXX..', 'X.XXXX.X', 'X.XXXX.X', '..XXXX..', '.X....X.', '...XX...'],
};
function spriteD(rows, x, y) {
  let main = '';
  let star = '';
  rows.forEach((row, j) => {
    for (let i = 0; i < row.length; i++) {
      if (row[i] === 'X') main += rectD(x + i, y + j, 1, 1);
      else if (row[i] === '*') star += rectD(x + i, y + j, 1, 1);
    }
  });
  return { main, star };
}
/** components/stats/pixels.tsx Pix, the calls the two tile pictures use. */
class Pix {
  constructor(n) { this.n = n; this.cells = new Map(); }
  p(x, y, k) { if (x >= 0 && y >= 0 && x < this.n && y < this.n) this.cells.set(x + ',' + y, k); return this; }
  h(x0, x1, y, k) { for (let x = x0; x <= x1; x++) this.p(x, y, k); return this; }
  v(x, y0, y1, k) { for (let y = y0; y <= y1; y++) this.p(x, y, k); return this; }
  frame(x, y, w, hh, k) { return this.h(x, x + w - 1, y, k).h(x, x + w - 1, y + hh - 1, k).v(x, y, y + hh - 1, k).v(x + w - 1, y, y + hh - 1, k); }
  fill(x, y, w, hh, k) { for (let j = 0; j < hh; j++) this.h(x, x + w - 1, y + j, k); return this; }
  svg(structure, accent) {
    let s = '';
    let a = '';
    this.cells.forEach((k, key) => {
      const [x, y] = key.split(',').map(Number);
      if (k === 'a') a += rectD(x, y, 1, 1);
      else s += rectD(x, y, 1, 1);
    });
    return '<svg width="40" height="40" viewBox="0 0 20 20" shape-rendering="crispEdges"><path d="' + s + '" fill="' + structure + '"/><path d="' + a + '" fill="' + accent + '"/></svg>';
  }
}
// components/stats/pictures.tsx Crates and Hourglass.
const PIC = 'components/stats/pictures.tsx';
inline(PIC, "P.h(0, 19, 16, 's').fill(3, 17, 3, 2, 's').fill(14, 17, 3, 2, 's').p(19, 15, 's');");
inline(PIC, 'const sides: Record<number, number> = { 3: 2, 4: 2, 5: 3, 6: 4, 7: 5, 8: 6, 9: 6, 10: 5, 11: 4, 12: 3, 13: 2, 14: 2 };');
function crates(finished, ink) {
  const per = F.crateUnit(finished, 6);
  const n = finished > 0 ? Math.min(6, Math.ceil(finished / per)) : 0;
  const p = new Pix(20);
  p.h(0, 19, 16, 's').fill(3, 17, 3, 2, 's').fill(14, 17, 3, 2, 's').p(19, 15, 's');
  for (let i = 0; i < n; i++) {
    const x = 1 + (i % 3) * 6;
    const y = i < 3 ? 11 : 5;
    p.frame(x, y, 5, 5, 'a').h(x + 1, x + 3, y + 2, 'a');
  }
  return p.svg(ink.pic, ink.hi);
}
function hourglass(fraction, ink) {
  const o = 2;
  const sides = { 3: 2, 4: 2, 5: 3, 6: 4, 7: 5, 8: 6, 9: 6, 10: 5, 11: 4, 12: 3, 13: 2, 14: 2 };
  const p = new Pix(20);
  p.h(o + 1, o + 14, o + 2, 's').h(o + 1, o + 14, o + 15, 's');
  Object.keys(sides).forEach((ys) => {
    const y = Number(ys);
    p.p(o + sides[y], o + y, 's').p(o + 15 - sides[y], o + y, 's');
  });
  const bottom = [14, 13, 12, 11, 10];
  const top = [7, 6, 5, 4, 3];
  const f = Math.max(0, Math.min(1, fraction));
  const k = f > 0 ? Math.max(1, Math.min(5, Math.round(f * 5))) : 0;
  for (let i = 0; i < k; i++) p.h(o + sides[bottom[i]] + 1, o + 14 - sides[bottom[i]], o + bottom[i], 'a');
  for (let j = 0; j < 5 - k && f > 0; j++) p.h(o + sides[top[j]] + 1, o + 14 - sides[top[j]], o + top[j], 'a');
  if (f > 0 && f < 1) p.v(o + 7, o + 8, o + bottom[k - 1] - 1, 'a');
  return p.svg(ink.pic, ink.data);
}

const MB = 1e6;
const TZ = 0;
/**
 * The local stats tables for data.json's few weeks: daily rows for every day, and one finished record per item this week.
 * Built the way utils/stats/slice.ts loadSlice reads them back.
 */
export function statsSlice(st) {
  const today = T.dayNumber(st.today);
  const range = I.rangeOf('week', today);
  const day = (n) => T.dayFromNumber(n);
  const rows = [];
  const dailyBy = new Map();
  const zero = (d) => ({ day: d, downloaded: 0, uploaded: 0, mobile: 0, wifi: 0, finished: 0, failed: 0, cancelled: 0, activeSecs: 0, torrentDownloaded: 0, blocked: 0, blockedTrackers: 0, cookiesHidden: 0 });
  for (const [d, mb, fin, secs, blocked, cookies] of st.earlier) {
    const r = zero(d);
    Object.assign(r, { downloaded: mb * MB, wifi: mb * MB, finished: fin, activeSecs: secs, blocked, blockedTrackers: Math.round(blocked * 0.4), cookiesHidden: cookies });
    dailyBy.set(d, r);
  }
  st.week.forEach((w, i) => {
    const d = day(range.start + i);
    const r = zero(d);
    Object.assign(r, { activeSecs: w.secs, blocked: w.blocked, blockedTrackers: Math.round(w.blocked * 0.4), cookiesHidden: w.cookies });
    w.items.forEach(([hour, via, mb, kind], k) => {
      const at = Date.parse(d + 'T00:00:00Z') / 1000 + hour * 3600 + 60 * (7 + 11 * k);
      const size = mb * MB;
      rows.push({
        id: d + '-' + k, kind, name: '', size, category: null, source: via === 'torrent' ? 'link' : null, activeSecs: Math.round(w.secs / w.items.length),
        sessionBytes: size, uploaded: 0, bytesWifi: size, bytesMobile: 0, addedAt: at - 600, finishedAt: at, retries: 0, via, host: null, media: null, format: null,
      });
      r.downloaded += size;
      r.wifi += size;
      r.finished += 1;
      if (via === 'torrent') r.torrentDownloaded += size;
    });
    dailyBy.set(d, r);
  });
  const dailyAll = [...dailyBy.values()].sort((a, b) => (a.day < b.day ? -1 : 1));
  const parts = {};
  for (const p of P.partsOfRows(rows, TZ)) {
    const e = ((parts[p.dim] ??= {})[p.key] ??= { count: 0, bytes: 0, secs: 0 });
    e.count += p.count;
    e.bytes += p.bytes;
    e.secs += p.secs;
  }
  let firstDay = null;
  for (const d of dailyAll) if (d.downloaded > 0 || d.finished > 0) firstDay = Math.min(firstDay ?? Infinity, T.dayNumber(d.day));
  const slice = {
    range, firstDay, dailyAll, daily: dailyAll.filter((d) => I.rangeHolds(range, T.dayNumber(d.day))), rows, monthly: [], parts,
    best: P.bestOfRows(rows), milestones: [], blockedSince: st.earlier[0][0],
  };
  return { slice, today, range, cards: S.cardsOf(slice, { today, tz: TZ }) };
}

/** The Pixel city at the width the Overview card gives it, as app/stats.tsx lays it out on this phone. */
function pixelCity({ buckets, busiest, selected, peakHour, finished, ink, width, kind }) {
  const scale = width >= DESIGN_W * 2 ? Math.floor(width / DESIGN_W) : Math.max(1, width / DESIGN_W);
  const W = Math.floor(width / scale);
  // layoutFor('week', ...)
  inline(PC, "return { pitch: 22, bw: 16, x0: Math.floor((W - 7 * 22) / 2) + 3, maxh: 34, wc: [3, 7, 11], ws: 2, wr: 4 };");
  const L = { pitch: 22, bw: 16, x0: Math.floor((W - 7 * 22) / 2) + 3, maxh: 34, wc: [3, 7, 11], ws: 2, wr: 4 };
  const ux = (i) => L.x0 + i * L.pitch;
  const mx = Math.max(0, ...buckets.map((b) => b.downloaded));
  const heights = buckets.map((b) => (b.downloaded > 0 && mx > 0 ? Math.max(2, Math.round((L.maxh * b.downloaded) / mx)) : 0));
  const hi = TM.lastBuilt(buckets);
  let gA = '', gB = '', fence = '', bA = '', bB = '', wOff = '', wOn = '', now = '', busy = '';
  buckets.forEach((b, i) => {
    const px = ux(i);
    const g = rectD(px, BASE + 1, L.bw, 2);
    if (b.weekend) gB += g;
    else gA += g;
    if (b.future) for (let k = 0; k < L.bw; k += 2) fence += rectD(px + k, BASE - 1, 1, 1);
    const h = heights[i];
    const top = BASE - h;
    if (i === (selected >= 0 ? selected : buckets.findIndex((x) => x.current))) {
      const nh = Math.max(3, h);
      now += frameD(px, BASE - nh, L.bw, nh);
    }
    if (h > 0) {
      if (i % 2) bB += rectD(px, top, L.bw, h);
      else bA += rectD(px, top, L.bw, h);
      let k = 0;
      for (let y = BASE - 1 - L.wr; y >= top + 2; y -= L.wr) {
        for (let c = 0; c < L.wc.length; c++, k++) {
          const w = rectD(px + L.wc[c], y, L.ws, L.ws === 2 && L.wr === 2 ? 1 : L.ws);
          if (k < b.finished) wOn += w;
          else wOff += w;
        }
      }
    }
    if (i === busiest) busy += frameD(px - 1, BASE - Math.max(3, h) - 1, L.bw + 2, Math.max(3, h) + 1);
  });
  let sky = null;
  if (peakHour != null) {
    const night = peakHour >= 20 || peakHour < 6;
    const x = Math.round(4 + (peakHour / 23) * (W - 16));
    const y = Math.round(9 - 6 * Math.sin((Math.PI * peakHour) / 23)) - 3;
    sky = { night, ...spriteD(night ? SPRITES.moon : SPRITES.sun, x, y) };
  }
  const labels = [];
  buckets.forEach((b, i) => {
    if (b.future) return;
    const mid = ux(i) + L.bw / 2;
    const top = BASE - Math.max(heights[i], 3);
    if (i === busiest) {
      labels.push({ x: mid, y: top - 9, text: 'Busiest', fill: ink.hi });
      labels.push({ x: mid, y: top - 3, text: F.fmtSize(b.downloaded), fill: ink.hi });
    } else labels.push({ x: mid, y: top - 3, text: b.downloaded > 0 ? F.fmtSize(b.downloaded) : '0', fill: ink.muted });
  });
  inline(PC, "out.push({ x: mid, y: top - 9, text: 'Busiest', fill: ink.hi });");
  const tickD = selected >= 0 ? rectD(Math.round(TM.centreOf(L, selected) - 1), RAIL_Y + 1, 2, 2) : '';
  const future = hi >= 0 && hi < buckets.length - 1;
  const pad = hi >= 0 ? ux(hi) + L.bw + 2 : W;
  const fits = hi >= 0 && pad + 4 <= W;
  const end = future && fits ? pad + 4 : W;
  let dots = '';
  if (future && fits) for (let x = end + 1; x < W; x += 2) dots += rectD(x, RAIL_Y, 1, 1);
  const rail = {
    laid: rectD(0, RAIL_Y, end, 1), dots,
    post: fits ? rectD(pad, 68, 1, 1) + rectD(pad + 1, 68, 1, 7) + rectD(pad + 2, 70, 1, 1) + rectD(pad + 3, 71, 1, 4) : '',
    pad: fits ? rectD(pad, 69, 1, 3) : '',
  };
  const path = (d, fill) => (d ? '<path d="' + d + '" fill="' + fill + '"/>' : '');
  const text = labels.map((l) => '<text x="' + l.x + '" y="' + l.y + '" text-anchor="middle" font-size="5.5" class=ctext fill="' + l.fill + '">' + esc(l.text) + '</text>').join('');
  const svg = '<svg width="' + W * scale + '" height="' + H * scale + '" viewBox="0 0 ' + W + ' ' + H + '" shape-rendering="crispEdges">' +
    path(rectD(0, 0, W, BASE), sky && !sky.night ? ink.skyDay : ink.sky) + (sky ? path(sky.main, ink.muted) + path(sky.star, ink.faint) : '') +
    path(gB, ink.groundB) + path(gA, ink.groundA) + path(bA, ink.bldA) + path(bB, ink.bldB) + path(wOff, ink.winOff) + path(wOn, ink.winOn) +
    path(now, ink.lineStrong) + path(busy, ink.hi) + path(fence, ink.line) + text +
    path(rectD(0, BASE, W, 1), ink.line) + path(rail.laid, ink.lineStrong) + path(rail.dots, ink.line) + path(rail.post, ink.lineStrong) + path(rail.pad, ink.muted) + path(tickD, ink.hi) +
    '</svg>';
  // The train sits on the selected day with one wagon per finished download (at most six), behind it.
  const trainH = Math.round(TRAIN_H * scale);
  const trainW = trainH * MP.MARK_RATIO;
  const n = TM.wagonCount(finished, WAGON_CAP);
  let deck = '';
  let crate = '';
  for (let w = 0; w < n; w++) {
    const x = 8 * (n - 1 - w);
    deck += rectD(x, 5, 7, 1) + rectD(x + 7, 4, 1, 1);
    crate += frameD(x + 1, 0, 5, 5) + rectD(x + 2, 2, 3, 1);
  }
  const cx = TM.centreOf(L, selected >= 0 ? selected : Math.max(0, hi));
  const wagons = n > 0 ? '<svg class=wag width="' + 8 * n * scale + '" height="' + 6 * scale + '" viewBox="0 0 ' + 8 * n + ' 6" shape-rendering="crispEdges" style="left:' + (BODYC - 16 - 8 * (n - 1)) * scale + 'px;top:' + (68 - TRAIN_TOP) * scale + 'px">' + path(deck, ink.lineStrong) + path(crate, ink.hi) + '</svg>' : '';
  const train = '<div class=train style="top:' + TRAIN_TOP * scale + 'px;width:' + trainW + 'px;height:' + trainH + 'px;transform:translateX(' + (cx - BODYC) * scale + 'px)">' + wagons + markSvg('tmark') + '</div>';
  const axis = buckets.map((b, i) => '<span style="left:' + ((ux(i) + L.bw / 2) * scale - 16) + 'px">' + DOW[T.weekdayOf(b.start)] + '</span>').join('');
  return '<div class=city style="height:' + H * scale + 'px">' + svg + train + '</div><div class=axis>' + axis + '</div>';
}

export function statsScreen(D) {
  const { slice, today, range, cards } = statsSlice(D.stats);
  const L = lookOf();
  const ink = INK.statsInk(L.colors);
  const f = (slot, size, lh) => L.fonts[slot].replace(' ', ' ' + size + 'px/' + lh + 'px ');
  const daily = slice.dailyAll;
  const buckets = I.bucketsFor(range, daily, today);
  const busiest = I.busiestBucket(buckets);
  const sel = buckets.findIndex((b) => b.current);
  const b = buckets[sel];
  const r1 = b.label + (b.current ? ' · so far' : '') + (sel === busiest ? ' · busiest ' + b.noun : '');
  const r2 = F.bucketReadout(b);
  const hint = 'Drag the train to read each day';
  inline('components/stats/OverviewSection.tsx', 'Drag the train to read each $' + '{unit}');
  const vs = D_.vsPrevious(daily, range, today)?.text ?? null;
  const caption = F.rangeCaption(range, today);
  const mostSecs = I.mostInOneRange([], range, undefined, slice.firstDay, slice.dailyAll);
  const place = cards.topPlace;
  const title = F.rangeTitle(range, today);
  const tile = (t, value, sub, pic, ic) =>
    '<div class=tile><div class=trow>' + (ic ? '<span class=tic style="color:' + ic[1] + '">' + icon(ic[0], 16) + '</span>' : '') + '<div class=tt>' + t + '</div><span class=chev>' + icon('chevron-right', 16) + '</span></div>' +
    '<div class=tbody><div class=big2>' + value + '</div>' + (pic ? '<div class=pic>' + pic + '</div>' : '') + '</div><div class=tsub>' + sub + '</div></div>';
  const parts = F.durationParts(cards.activeSecs).map((p, i) => (i ? ' ' : '') + p.n + '<small> ' + p.unit + '</small>').join('');
  const kinds = ['week', 'month', 'year', 'all'];
  const chevL = '<div class=ib style="transform:scaleX(-1)">' + icon('chevron-right', 24) + '</div>';
  const chevR = '<div class="ib off">' + icon('chevron-right', 24) + '</div>';
  return {
    css: '.content{padding:0 16px;flex:1;overflow:hidden}' +
      '.seg{height:44px;padding:3px;display:flex;gap:3px;border-radius:10px;border:1px solid var(--border);background:var(--surface)}' +
      '.sg{flex:1;display:flex;align-items:center;justify-content:center;border-radius:7px;font:' + f('bodyStrong', 13, 16) + ';color:var(--muted)}.sg.on{background:var(--accent);color:var(--on-accent)}' +
      '.rnav{display:flex;align-items:center;justify-content:space-between;margin:4px -8px}.rnav .ib.off{opacity:.4}.rl{font:' + f('bodyStrong', 15, 20) + ';font-variant-numeric:tabular-nums}' +
      '.sbar{margin:0 -16px;padding:4px 16px;border-bottom:1px solid var(--border);display:flex;gap:8px;overflow:hidden}' +
      '.schip{min-height:44px;padding:0 16px;border-radius:999px;border:1px solid var(--border-strong);display:flex;align-items:center;font:' + f('bodyStrong', 13, 16) + ';white-space:nowrap;flex-shrink:0}.schip.on{background:var(--accent);border-color:var(--accent);color:var(--on-accent)}' +
      '.ocard{margin-top:12px;margin-bottom:8px;background:var(--surface);border:1px solid var(--border);border-radius:14px;overflow:hidden}' +
      '.hero{padding:14px 14px 10px;display:flex;flex-direction:column;gap:2px}.hero .big{font:' + f('heading', 32, 37) + ';font-variant-numeric:tabular-nums}' +
      '.lbl{display:flex;align-items:center;justify-content:space-between;margin-right:-10px;min-height:28px;font:' + f('body', 13, 18) + ';color:var(--muted)}.lbl .ib{color:var(--muted)}' +
      '.vs{font:' + f('body', 13, 18) + ';color:var(--muted);font-variant-numeric:tabular-nums}' +
      '.city{position:relative}.city>svg{display:block}.ctext{font-family:' + L.fonts.bodyStrong.replace(/^\d+ /, '') + ';font-weight:' + L.fonts.bodyStrong.split(' ')[0] + '}' +
      '.train{position:absolute;left:0}.train .tmark{position:absolute;left:0;top:0;width:100%;height:100%}.train .wag{position:absolute}' +
      '.axis{height:16px;margin-top:2px;position:relative}.axis span{position:absolute;top:0;width:32px;text-align:center;font:' + f('mono', 11, 14) + ';color:var(--muted)}' +
      '.read{display:flex;align-items:center;border-top:1px solid var(--border);padding:0 2px;min-height:64px}.read .ib{color:var(--text)}' +
      '.ro{flex:1;padding:12px 4px;display:flex;flex-direction:column;align-items:center;gap:2px;text-align:center}' +
      '.r1{font:' + f('bodyStrong', 14, 19) + '}.r2{font:' + f('mono', 12, 16) + ';color:var(--muted);font-variant-numeric:tabular-nums}.hint{font:' + f('body', 12, 16) + ';color:var(--muted)}' +
      '.grid{display:flex;flex-wrap:wrap;gap:8px}' +
      '.tile{flex:1 1 45%;min-height:122px;background:var(--surface);border:1px solid var(--border);border-radius:14px;padding:14px;display:flex;flex-direction:column;gap:8px;justify-content:space-between;position:relative}' +
      '.trow{display:flex;align-items:center;gap:8px;height:16px;padding-right:24px}.tt{font:' + f('bodyStrong', 12, 16) + ';color:var(--muted)}.tic{display:flex}' +
      '.chev{position:absolute;top:14px;right:14px;color:var(--muted);display:flex}' +
      '.tbody{display:flex;align-items:flex-end;justify-content:space-between;gap:12px;margin-top:auto}' +
      '.big2{font:' + f('monoBold', 22, 28) + ';height:28px;font-variant-numeric:tabular-nums;white-space:nowrap}.big2 small{font:' + f('bodyStrong', 12, 16) + ';color:var(--muted)}' +
      '.pic{width:40px;height:40px;display:flex;align-items:flex-end;justify-content:flex-end}.pic svg{display:block}' +
      '.tsub{height:16px;margin-top:-4px;font:' + f('body', 12, 16) + ';color:var(--muted);white-space:nowrap;overflow:hidden}',
    body: statusBar() + header(C.title) +
      '<div class=content>' +
      '<div class=seg>' + kinds.map((k) => '<div class="sg' + (k === 'week' ? ' on' : '') + '">' + C.ranges[k] + '</div>').join('') + '</div>' +
      '<div class=rnav>' + chevL + '<div class=rl>' + title + '</div>' + chevR + '</div>' +
      '<div class=sbar>' + ['overview', 'cargo', 'saved', 'speed', 'blocker', 'records'].map((k) => '<div class="schip' + (k === 'overview' ? ' on' : '') + '">' + C.sections[k] + '</div>').join('') + '</div>' +
      '<div class=ocard><div class=hero><div class=big>' + F.fmtSize(cards.downloaded) + '</div>' +
      '<div class=lbl><span>' + caption + '</span><div class=ib>' + icon('about', 16) + '</div></div>' + (vs ? '<div class=vs>' + vs + '</div>' : '') + '</div>' +
      pixelCity({ buckets, busiest, selected: sel, peakHour: cards.heat.ready ? cards.heat.peakHour : null, finished: cards.finished, ink, width: 434 - 32 - 2, kind: 'week' }) +
      '<div class=read>' + chevL + '<div class=ro><div class=r1>' + r1 + '</div><div class=r2>' + r2 + '</div><div class=hint>' + hint + '</div></div>' + '<div class=ib>' + icon('chevron-right', 24) + '</div></div></div>' +
      '<div class=grid>' +
      tile(C.tiles.finished, F.fmtCount(cards.finished), cards.failed > 0 ? C.tiles.failed(F.fmtCount(cards.failed)) : C.tiles.noneFailed, crates(cards.finished, ink)) +
      tile(C.tiles.time, parts, C.tiles.timeSub, hourglass(mostSecs > 0 ? Math.min(1, cards.activeSecs / mostSecs) : 0, ink)) +
      tile(C.tiles.topSource, place ? C.viaShort[place.via] : '—', place ? C.tiles.ofBytes(place.pct) : C.tiles.notEnough, '', ['download', place ? ink.data : ink.lineStrong]) +
      tile(C.tiles.blocked, F.fmtCount(cards.blocker.blocked + cards.blocker.cookies), C.tiles.blockedSub, '', ['shield', cards.blocker.blocked ? ink.data : ink.lineStrong]) +
      '</div></div>' + gesture(),
  };
}
