/**
 * Timing and pure helpers for the small touches: the finish flip, the button that becomes the bar, the refresh
 * train, the file list arriving, the copied check and the Stats count-up. Most are 600 ms or less; the refresh train
 * is the exception (up to 1.5 s, and at least 650 ms once it starts). Each moves in hard pixel steps (never a smooth
 * tween) and has a still version for "Remove animations".
 * No React Native imports here, so the Node checks can load it.
 */

/** A finished card's button turns into a check over this many pixel frames, each held this long. */
export const FINISH_FLIP_FRAMES = 3;
export const FINISH_FLIP_FRAME_MS = 90;

/** The Download button squeezes into the progress bar: 4 hard steps over 220 ms. */
export const MORPH_MS = 220;
export const MORPH_STEPS = 4;

/** The refresh train crosses the top in 30 steps and never stays longer than this. */
export const REFRESH_TRAIN_MS = 1500;
export const REFRESH_TRAIN_STEPS = 30;
/** The refresh ended before the crossing did: the train dashes the rest of the way in this long at the least. */
export const REFRESH_QUICK_MS = 300;
/**
 * Once the train has started, its crossing takes at least this long from the start, even when the refresh ends at
 * once. Thirty steps in 300 ms is 10 ms a step, under a frame at 60 Hz, so steps are dropped and it reads as a jump.
 * At 650 ms a step is about 22 ms, a little over one frame: each step gets drawn and the train is seen to cross,
 * though it still moves on almost every frame. The refresh itself is already over, so nothing is held back but the
 * train.
 */
export const REFRESH_MIN_CROSS_MS = 650;

/**
 * Pull to refresh: the platform spinner is moved this many dp above the screen so its ring and shadow never show
 * (transparent colours alone still leave the shadow). Our own train is the only indicator.
 */
export const HIDDEN_SPINNER_OFFSET = -400;

/** Torrent files slide in one after another: this long between rows, only for the first rows. */
export const FILE_STAGGER_MS = 20;
export const FILE_STAGGER_ROWS = 20;
export const FILE_SLIDE_MS = 150;
export const FILE_SLIDE_STEPS = 3;
export const FILE_SLIDE_PX = 12;

/** A copy icon shows a check for this long. */
export const COPIED_MS = 1200;

/** Stats totals count up from zero in this many steps over this long. */
export const COUNT_UP_MS = 600;
export const COUNT_UP_STEPS = 12;

/** Hold a 0..1 progress at one of `steps` flat levels: 0, 1/steps, ... 1. */
export function stepped(p: number, steps: number): number {
  'worklet';
  const c = p <= 0 || p !== p ? 0 : p >= 1 ? 1 : p;
  return Math.min(1, Math.floor(c * steps) / steps);
}

/** Delay before row `index` starts sliding in; rows past the cap show at once (null). */
export function fileStaggerDelay(index: number): number | null {
  return Number.isInteger(index) && index >= 0 && index < FILE_STAGGER_ROWS ? index * FILE_STAGGER_MS : null;
}

/** The whole file-arrival cascade, for the last animated row: well under the 600 ms ceiling. */
export const FILE_CASCADE_MS = (FILE_STAGGER_ROWS - 1) * FILE_STAGGER_MS + FILE_SLIDE_MS;

/** Fast at first, slowing at the end: ease-out cubic of a 0..1 share. */
export function countUpShare(step: number): number {
  const t = Math.min(1, Math.max(0, step / COUNT_UP_STEPS));
  return 1 - Math.pow(1 - t, 3);
}

/**
 * Scales every number in an already formatted total ("48.2 GB", "2 h 5 min", "1,204") by `share`, keeping each
 * number's decimals, so the unit and the layout never change while it counts.
 */
export function countUpText(text: string, share: number): string {
  if (share >= 1) return text;
  const k = Math.max(0, share);
  return text.replace(/\d[\d,]*(?:\.(\d+))?/g, (m, frac?: string) => {
    const dec = frac ? frac.length : 0;
    const v = parseFloat(m.replace(/,/g, '')) * k;
    return dec ? v.toFixed(dec) : String(Math.round(v));
  });
}
