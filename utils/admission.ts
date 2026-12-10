/**
 * Admission check for adding a torrent or a link download. Pure: no React, no react-native.
 *
 * The rule (handbook/engine-boundary.md, "Free space and admission"): a selection is let in when
 * `need <= free - reserve - pendingNeed`, where `reserve` is the storage guard's own pause line
 * (`reserveBytes(total)`, the same number StorageGuard.kt pauses every download under). So a download let in never
 * drops free space below the line that would pause it, and nothing is kept twice: `admissionFree` takes off the
 * part of the reserve above 200 MB and `admit` the 200 MB, which add up to the reserve once. "Tight" leaves under
 * 1 GB over the budget.
 * Kotlin port `Admission.kt` must match `scripts/fixtures/admission-vectors.json`.
 */

import { guardReserveOf } from '../components/transfers/freeSpace.ts';

/** The part of the storage reserve `admit` keeps itself; `admissionFree` takes off the rest. */
export const ADMISSION_RESERVE_BYTES = 200 * 1024 * 1024;
/** Tight is the band of less than this left over the budget. */
const ADMISSION_TIGHT_BAND_BYTES = 1024 * 1024 * 1024;

/**
 * The free space to hand to `admit`, from `getFreeSpace`: the smaller of the folder and the SAF target, less the
 * part of the storage rule's reserve (up to 1 GiB, see freeSpace.ts) that admission's own 200 MB doesn't cover.
 * Without it a download admission lets in is paused as Storage full the moment it starts, and the app asked for
 * less than the share card does (QuickShareAdd.lowSpace uses StorageGuard.shareCardFree, the same rule).
 */
export function admissionFree(fs: { freeBytes: number; totalBytes?: number; targetFreeBytes?: number | null }): number {
  const free = Math.min(fs.freeBytes, fs.targetFreeBytes ?? fs.freeBytes);
  const extra = Math.max(0, guardReserveOf(fs) - ADMISSION_RESERVE_BYTES);
  return Math.max(0, free - extra);
}

export type AdmissionResult = 'Fits' | 'Tight' | 'DoesntFit';

export interface AdmissionInput {
  /** Free bytes on the target (the smaller of the folder and SAF target when staged). */
  freeBytes: number;
  /** What unfinished torrents and link downloads still have to write (`pendingNeedOf`). */
  pendingNeed: number;
  /** 2 when the folder is SAF-staged, else 1. */
  stagingFactor: number;
  /** Bytes of the selection being added. */
  selectionBytes: number;
}

export interface AdmissionOutcome {
  result: AdmissionResult;
  /** selectionBytes x stagingFactor. */
  need: number;
  /** freeBytes - pendingNeed - 200 MB. */
  budget: number;
  /** budget - need. Negative only when DoesntFit. */
  leftAfter: number;
}

/** A torrent as pending need sees it. */
export interface PendingTorrent {
  id?: string;
  name?: string;
  finished?: boolean;
  /** `user` when the person paused it: it holds no space, since the engine checks its resume for space again. */
  pausedBy?: string | null;
  /** The engine's state (`DOWNLOADING`, `QUEUED`...): whether a Pause would stop it. */
  state?: string;
  includedBytes?: number;
  downloadedBytes: number;
}

/** A link download (or saved stream) as pending need sees it. `DownloadSnapshot` fits. */
export interface PendingDownload {
  id?: string;
  name?: string;
  state: string;
  /** `user` when the person paused it: it holds no space until they resume it, since that resume is checked for space. */
  pausedBy?: string | null;
  /** Bytes, or null/0 while the server has not said. A stream's size is an estimate. */
  size: number | null;
  downloaded: number;
  error?: { code: string; httpStatus?: number | null } | null;
}

/** Same set as Kotlin `AutoRetry.RETRY_STATUSES`: an error worth another try. */
const RETRYABLE_STATUSES = [408, 429, 500, 502, 503, 504];

/**
 * Will this link download write bytes without the person doing anything? queued, resolving, downloading, and paused
 * by a rule (storage, Wi-Fi, schedule, battery; or no reason given) will: the rule lifts and it goes on by itself.
 * Paused by the user will not: pausing is how someone makes room for something else, and the engine checks a resume
 * for space (`storage_guard::resume_fits`: what is left to write must leave the storage reserve free), holding it as
 * Storage full without that room.
 * `error` will only when auto-retry would retry it. `finished`, `verifying` (everything is written),
 * `needs_link` (waits for the user) and any other error will not.
 */
function downloadStillWrites(d: Pick<PendingDownload, 'state' | 'error' | 'pausedBy'>): boolean {
  switch (d.state) {
    case 'queued':
    case 'resolving':
    case 'downloading':
      return true;
    case 'paused':
      return d.pausedBy !== 'user';
    case 'error': {
      const code = d.error?.code;
      if (code === 'NETWORK' || code === 'STALLED') return true;
      return code === 'HTTP_STATUS' && RETRYABLE_STATUSES.includes(d.error?.httpStatus ?? -1);
    }
    default:
      return false;
  }
}

/**
 * What one torrent still has to write: included minus downloaded, 0 when finished. A torrent the user paused counts
 * as 0, like a link download: the engine checks its resume for space and holds it as Storage full without room, so
 * pausing it really frees its room. A torrent held by a rule (storage, Wi-Fi...) still counts: it goes on by itself.
 */
export function torrentNeedOf(t: PendingTorrent): number {
  if (t.finished || t.pausedBy === 'user') return 0;
  return Math.max(0, (t.includedBytes ?? 0) - t.downloadedBytes);
}

/** What one link download still has to write: size minus downloaded when it will still write and the size is known. */
export function downloadNeedOf(d: PendingDownload): number {
  if (!downloadStillWrites(d) || !d.size || d.size <= 0) return 0;
  return Math.max(0, d.size - d.downloaded);
}

/**
 * pendingNeed: sum of max(0, includedBytes - progressBytes) over unfinished torrents, plus
 * max(0, size - downloaded) over link downloads that will still write and have a known size.
 * A torrent or link download the user paused counts as 0 (see `torrentNeedOf`, `downloadStillWrites`).
 * Streams count with their estimated size, and an unknown size counts as 0.
 * Both lists are required: leaving the downloads out lets two big links be admitted against the same free space.
 * No staging factor here, for either kind: only the new selection is doubled.
 */
export function pendingNeedOf(torrents: readonly PendingTorrent[], downloads: readonly PendingDownload[]): number {
  let need = 0;
  for (const t of torrents) need += torrentNeedOf(t);
  for (const d of downloads) need += downloadNeedOf(d);
  return need;
}

/** The unfinished download holding the most space, for "Fedora ISO still needs 1.9 GB". */
export interface PendingHolder {
  kind: 'torrent' | 'download';
  id: string;
  name: string;
  /** Bytes it still has to write. */
  remaining: number;
  /** How many unfinished downloads hold space, this one included. */
  count: number;
  /**
   * The person can pause it, and pausing it gives its room back: a link download that is queued, resolving or
   * downloading, or a torrent that is queued, starting, checking or downloading. Not one already paused, in an error,
   * or moving.
   */
  pausable: boolean;
}

/** Torrent states a Pause stops, so the room the torrent still needs is given back (`torrentNeedOf`). */
const TORRENT_PAUSABLE: ReadonlySet<string> = new Set(['QUEUED', 'INITIALIZING', 'CHECKING', 'DOWNLOADING']);

/** The download with the largest pending need (the same count as `pendingNeedOf`), or null when none holds any. */
export function biggestPending(torrents: readonly PendingTorrent[], downloads: readonly PendingDownload[]): PendingHolder | null {
  let best: PendingHolder | null = null;
  let count = 0;
  const consider = (kind: PendingHolder['kind'], id: string | undefined, name: string | undefined, remaining: number, pausable: boolean) => {
    if (remaining <= 0) return;
    count++;
    if (id && (!best || remaining > best.remaining)) best = { kind, id, name: name || 'Unnamed download', remaining, count: 0, pausable };
  };
  for (const t of torrents) consider('torrent', t.id, t.name, torrentNeedOf(t), TORRENT_PAUSABLE.has(t.state ?? ''));
  for (const d of downloads) consider('download', d.id, d.name, downloadNeedOf(d), d.state === 'queued' || d.state === 'resolving' || d.state === 'downloading');
  const found = best as PendingHolder | null;
  return found ? { ...found, count } : null;
}

/**
 * A size estimate the space check can use, or null to treat the size as unknown. A stream's size is bandwidth times
 * duration; a playlist with a wrong duration or bandwidth can give a number larger than the whole phone, which
 * would refuse a one-minute video. No real file is larger than the volume it is saved on, so such an estimate is
 * dropped, not used to refuse (the engine stops a download that really runs out of room as Storage full).
 * The engine applies the same rule (`stream/plan.rs` `est_bytes` drops a bitrate over 400 Mbit/s or a duration over
 * 24 hours before an estimate reaches the app, and `usable_est` drops one larger than the volume before it is stored
 * as the size), so the app and the engine never disagree on which estimates count.
 * Only for estimates: an exact size larger than the volume really doesn't fit.
 */
export function usableEstimate(bytes: number | null | undefined, totalBytes: number | null | undefined): number | null {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes <= 0) return null;
  if (typeof totalBytes === 'number' && totalBytes > 0 && bytes > totalBytes) return null;
  return bytes;
}

export type OneTapDecision = 'add' | 'addWithNotice' | 'openSheet';

/** Search one-tap column: Fits adds, Tight adds with a notice, DoesntFit opens the file sheet. */
export function oneTapDecision(result: AdmissionResult): OneTapDecision {
  if (result === 'Fits') return 'add';
  if (result === 'Tight') return 'addWithNotice';
  return 'openSheet';
}

/** Decide whether a selection fits. Fits: need <= budget - 1 GB. Tight: need <= budget. Else DoesntFit. */
export function admit({ freeBytes, pendingNeed, stagingFactor, selectionBytes }: AdmissionInput): AdmissionOutcome {
  const need = selectionBytes * stagingFactor;
  const budget = freeBytes - pendingNeed - ADMISSION_RESERVE_BYTES;
  const leftAfter = budget - need;
  let result: AdmissionResult;
  if (need <= budget - ADMISSION_TIGHT_BAND_BYTES) result = 'Fits';
  else if (need <= budget) result = 'Tight';
  else result = 'DoesntFit';
  return { result, need, budget, leftAfter };
}
