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

/**
 * Pull to refresh. The pull arms at REFRESH_PULL_PX and disarms only below REFRESH_DISARM_PX, so a finger resting on
 * the line does not flicker. While pulling, the train steps in with the finger in REFRESH_PULL_STEPS steps.
 */
export const REFRESH_PULL_PX = 90;
export const REFRESH_DISARM_PX = 84;
export const REFRESH_PULL_STEPS = 16;
/** The longest the strip opens, however far the finger goes. */
export const REFRESH_PULL_MAX_PX = 160;
/** "Pull to refresh" fades in from this far down. */
export const REFRESH_WORD_PX = 40;
/** Armed, the train hums: a 1 px move this often. */
export const REFRESH_HUM_MS = 60;
/** Let go armed: the train sprints off in 8 steps while the strip settles to its thin band. */
export const REFRESH_SPRINT_MS = 250;
export const REFRESH_SPRINT_STEPS = 8;
export const REFRESH_SETTLE_MS = 250;
export const REFRESH_STRIP_PX = 28;
/** Let go early: the train rolls back out in 8 steps and the list eases back. */
export const REFRESH_BACK_MS = 240;
export const REFRESH_BACK_STEPS = 8;
/**
 * While the refresh runs, the train crosses the band once in 20 steps. A step shorter than one frame at 60 Hz
 * (16.7 ms) is dropped and the train reads as a jump, so steps stay at least a frame long: 450 ms in 20 is 22.5 ms.
 */
export const REFRESH_TRAIN_MS = 450;
export const REFRESH_TRAIN_STEPS = 20;
/** The band closes this fast once the refresh is over. */
export const REFRESH_COLLAPSE_MS = 200;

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

/** How far the strip opens for a finger moved `finger` px down: 0.6 of it up to the threshold, then it resists. */
export function refreshPull(finger: number): number {
  'worklet';
  const p = (finger > 0 ? finger : 0) * 0.6;
  if (p <= REFRESH_PULL_PX) return p;
  return Math.min(REFRESH_PULL_MAX_PX, REFRESH_PULL_PX + (p - REFRESH_PULL_PX) * 0.35);
}

/** Armed or not at this pull, given whether it was armed a moment ago (the gap between 84 and 90 holds either). */
export function refreshArmed(pull: number, wasArmed: boolean): boolean {
  'worklet';
  return wasArmed ? pull >= REFRESH_DISARM_PX : pull >= REFRESH_PULL_PX;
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
