// Caption under the Add torrent preview. Pure: no React.
// The budget is free space minus what the user's other downloads still need minus the storage reserve, so the
// caption says so when other downloads are pending; otherwise "Free on device" and "Leaves" would not add up.
import { formatBytes } from '../constants/format.ts';
import { spaceCheckCopy } from '../constants/copy.ts';
import type { AdmissionOutcome, PendingHolder } from './admission.ts';

const MB = 1024 * 1024;
/** Longest download name the banner sentence quotes whole; a longer one is cut with an ellipsis. */
const HOLDER_NAME_MAX = 40;

/**
 * How much the user must free for a DoesntFit selection to be let in: need minus budget, rounded up to a whole MB
 * so freeing the amount shown is always enough. The same rule is in the share card (QuickShareAdd.lowSpace).
 */
export function shortfallBytes(out: AdmissionOutcome): number {
  return Math.ceil(Math.max(1, out.need - out.budget) / MB) * MB;
}

/**
 * What to do when a selection doesn't fit, in one line. It names one number, the space to free, and not a "free"
 * figure: Maglev keeps part of the phone's free space for the phone, so any "free" number here would disagree with
 * the one in Android's Settings. With other downloads pending, it says they hold the rest.
 */
export function freeUpLine(out: AdmissionOutcome, pendingNeed: number): string {
  const line = `Free up ${formatBytes(shortfallBytes(out))} to download this.`;
  return pendingNeed > 0 ? `${line} Your other downloads are using the rest.` : line;
}

/**
 * The caption for a Tight or DoesntFit outcome, or null when the selection fits comfortably. `reserve` is the space
 * kept free in all (`reserveBytes(total)` from freeSpace.ts: `admissionFree` and `admit` take it off together).
 */
export function admissionCaption(out: AdmissionOutcome, pendingNeed: number, reserve: number): string | null {
  const others = pendingNeed > 0;
  const spare = formatBytes(reserve);
  if (out.result === 'DoesntFit') return freeUpLine(out, pendingNeed);
  if (out.result === 'Tight') {
    return others
      ? `Leaves ${formatBytes(out.leftAfter)} free after your other downloads finish (${formatBytes(pendingNeed)} still to come, ${spare} kept spare)`
      : `Leaves ${formatBytes(out.leftAfter)} free (${spare} kept spare)`;
  }
  return null;
}

/**
 * The body of the "Not enough space" banner on the link sheets: the space to free, and why when other downloads hold
 * it. With the biggest holder known it is named with what it still needs ("Fedora ISO needs 1.9 GB more"), and when
 * pausing it alone would make room and it can be paused (`pausable`: a running link download, since a link download
 * the user paused holds no space; see admission.ts) the line says so. A long name is cut so the sentence stays short.
 */
export function noSpaceBody(out: AdmissionOutcome, pendingNeed: number, holder?: PendingHolder | null): string {
  if (!holder || pendingNeed <= 0) return freeUpLine(out, pendingNeed);
  const line = `Free up ${formatBytes(shortfallBytes(out))} to download this.`;
  const others = Math.max(0, holder.count - 1);
  const chars = Array.from(holder.name);
  const name = chars.length > HOLDER_NAME_MAX ? `${chars.slice(0, HOLDER_NAME_MAX - 1).join('').trimEnd()}…` : holder.name;
  const who = spaceCheckCopy.holder(name, formatBytes(holder.remaining), others, formatBytes(Math.max(0, pendingNeed - holder.remaining)));
  const pause = holder.pausable && shortfallBytes(out) <= holder.remaining ? ` ${spaceCheckCopy.pauseToFit}` : '';
  return `${line} ${who}${pause}`;
}
