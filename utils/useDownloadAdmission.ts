import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { useFocusEffect, useIsFocused } from 'expo-router';
import { maglevEngine, type FreeSpace } from 'maglev-engine';
import { useEngineTelemetry } from '../context/EngineContext';
import { admissionFree, admit, biggestPending, pendingNeedOf, usableEstimate, type AdmissionOutcome, type PendingHolder } from './admission';
import { noSpaceBody } from './admissionCopy';

/** How often a sheet that says "Not enough space" looks again, so space freed in another app lets the download go. */
export const SPACE_RECHECK_MS = 5000;

/**
 * Free space for a screen or sheet that checks a download against it. Read when `active` turns on (and when `key`
 * changes while it is on), when the app comes back to the front, and when the screen is focused again (back from
 * Free up space). The last answer is kept while `active` is off, so a preview that is starting still shows it.
 * `recheck` reads it at once; only the newest read's answer is kept.
 */
export function useFreeSpace(active: boolean, key?: unknown): { free: FreeSpace | null; recheck: () => Promise<void> } {
  const [free, setFree] = useState<FreeSpace | null>(null);
  const seq = useRef(0);
  const activeRef = useRef(active);
  activeRef.current = active;
  const recheck = useCallback(async () => {
    const n = ++seq.current;
    try {
      const res = await maglevEngine.getFreeSpace();
      if (n === seq.current) setFree(res.ok ? res : null);
    } catch {
      if (n === seq.current) setFree(null);
    }
  }, []);
  useEffect(() => {
    if (active) void recheck();
  }, [active, key, recheck]);
  // An answer that lands after the screen closed is dropped.
  useEffect(() => () => void seq.current++, []);
  useEffect(() => {
    const sub = AppState.addEventListener('change', (s) => {
      if (s === 'active' && activeRef.current) void recheck();
    });
    return () => sub.remove();
  }, [recheck]);
  useFocusEffect(
    useCallback(() => {
      if (activeRef.current) void recheck();
    }, [recheck]),
  );
  return { free, recheck };
}

/**
 * While `when` holds, reads free space again every few seconds, only while the app is in front and this screen is
 * focused (a sheet left open under Free up space or another screen stops; coming back reads at once, see useFreeSpace).
 */
export function useSpaceRecheck(when: boolean, recheck: () => Promise<void>): void {
  const focused = useIsFocused();
  useEffect(() => {
    if (!when || !focused) return;
    const id = setInterval(() => {
      if (AppState.currentState === 'active') void recheck();
    }, SPACE_RECHECK_MS);
    return () => clearInterval(id);
  }, [when, focused, recheck]);
}

export interface DownloadAdmission {
  free: FreeSpace | null;
  outcome: AdmissionOutcome | null;
  doesntFit: boolean;
  /** Body for the "Not enough space" banner: the figures and the reason. Undefined unless `doesntFit`. */
  noSpace: string | undefined;
  /** The unfinished download holding the most space, when other downloads hold any. */
  holder: PendingHolder | null;
  /** Reads free space again now (the banner's Check again). */
  recheck: () => Promise<void>;
}

/**
 * Free space and the admission check for a web-link download (Add download, Download options and the browser's
 * sheets share it). `estimate`: the size is a stream's or a site's guess, so one larger than the whole volume is
 * treated as unknown rather than refused (`usableEstimate`). While the selection doesn't fit, free space is read
 * again every few seconds, so the Start button turns on as soon as there is room.
 */
export function useDownloadAdmission(size: number | null | undefined, active: boolean, opts?: { estimate?: boolean }): DownloadAdmission {
  const { telemetry, downloads } = useEngineTelemetry();
  const { free, recheck } = useFreeSpace(active);
  const freeBytes = free ? admissionFree(free) : null;
  const pendingNeed = pendingNeedOf(telemetry.torrents, downloads);
  const holder = useMemo(() => biggestPending(telemetry.torrents, downloads), [telemetry.torrents, downloads]);
  const selection = opts?.estimate ? usableEstimate(size, free?.totalBytes) : size;
  const outcome =
    freeBytes !== null && selection
      ? admit({
          freeBytes,
          pendingNeed,
          stagingFactor: free?.mode === 'staging' ? 2 : 1,
          selectionBytes: selection,
        })
      : null;
  const doesntFit = outcome?.result === 'DoesntFit';
  useSpaceRecheck(active && doesntFit, recheck);
  return {
    free,
    outcome,
    doesntFit,
    noSpace: doesntFit && outcome ? noSpaceBody(outcome, pendingNeed, holder) : undefined,
    holder,
    recheck,
  };
}
