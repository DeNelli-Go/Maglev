import { useCallback, useEffect, useRef, useState } from 'react';
import { useFocusEffect } from 'expo-router';
import { maglevEngine, type VideoJob, type VideoQueue } from 'maglev-engine';
import { linkBatchCopy, messageBarCopy, signInCopy } from '../../constants/copy';
import { useEngineActions } from '../../context/EngineContext';
import { addedCount, retryableEntries } from '../../utils/videoPlaylist';
import { UNDO_BASE_MS, batchUndoWindowMs } from '../../utils/undoWindow';
import { refreshBatchUndoTimeout } from '../../utils/batchUndoNative';
import { markSeenQueues, seenQueues } from '../../utils/prefs/seenQueues';
import { ABSENCE_GRACE_MS } from './messageBarModel';

const POLL_MS = 4000;
/** While a batch or playlist is adding or being undone: the bar's count follows each link, not every fourth second. */
const BUSY_POLL_MS = 1000;
/**
 * Failed reads that span longer than this clear the lists: a gone engine must not leave a live "Adding 3 of 8" bar.
 * Shorter than it, the last good lists stay, like the bar's own grace for an item that flickers out for a read.
 */
const FAILED_READS_CLEAR_MS = ABSENCE_GRACE_MS + POLL_MS;

/** Entries of a batch that have a final result. The line counts these, never the position in the list. */
export function batchDone(q: VideoQueue): number {
  return q.counts ? Math.max(0, q.total - q.counts.waiting) : q.done;
}

/** Still adding: a batch or playlist that runs or waits for Wi-Fi. */
export function queueLive(q: VideoQueue): boolean {
  return q.state === 'running' || q.state === 'waitingNetwork';
}

/**
 * A finished queue with nothing left to act on: every entry went in (or the batch was undone). Failed, stopped and
 * storage-full results keep their row, because the person has something to do about them.
 */
export function queueAllAdded(q: VideoQueue): boolean {
  if (q.batch) {
    const c = q.counts;
    return q.state === 'undone' || (q.state === 'done' && (c?.failed ?? 0) + (c?.timeout ?? 0) === 0 && Object.keys(q.stoppedSites ?? {}).length === 0);
  }
  return q.state === 'done' && q.total > 0 && addedCount(q.entries) === q.total && retryableEntries(q.entries, q.state).length === 0;
}

/** Ended and still showing a row: something to fix, not adding, not being undone, not everything in. */
export function endedWithProblems(q: VideoQueue): boolean {
  return !queueLive(q) && q.state !== 'undoing' && !queueAllAdded(q);
}

/**
 * The ended queues whose row should go now: one the person already saw in an earlier app run ([carried]: a summary
 * from before a restart is not news), and every one but the newest of its kind (a batch or a playlist), so an "Added 3
 * of 5" never stacks under a later one. A batch inside its Undo window stays, since Undo needs the saved list, and so
 * does one whose Needs you notice is still in the shade: its Show details opens that queue, which must still be there.
 */
export function staleQueueIds(queues: readonly VideoQueue[], carried: ReadonlySet<string>, now: number): string[] {
  const ended = queues.filter(endedWithProblems);
  const newest = (batch: boolean) => Math.max(-1, ...ended.filter((q) => !!q.batch === batch).map((q) => q.createdAt ?? 0));
  return ended
    .filter((q) => !batchCanUndo(q, now) && q.noticeShowing !== true && (carried.has(q.id) || (q.createdAt ?? 0) < newest(!!q.batch)))
    .map((q) => q.id);
}

/** True while the batch's Undo is still offered: its window has not ended and it is not already being undone. */
export function batchCanUndo(q: VideoQueue, now: number): boolean {
  return !!q.batch && q.state !== 'undoing' && q.state !== 'undone' && typeof q.createdAt === 'number' && now < q.createdAt + batchUndoWindowMs();
}

/**
 * The reason line when the list stopped itself, built from the code that stopped it. Null when it didn't, and the bare
 * "The list stopped" when the code has no reason of its own (or the site that asked is unknown).
 */
export function listStoppedLine(q: VideoQueue): string | null {
  if (!q.listStoppedBy) return null;
  const by = q.listStoppedBy;
  const reason =
    by === 'SIGN_IN_MISSING'
      ? q.listStoppedSite
        ? signInCopy.listStoppedNotSignedIn(q.listStoppedSite)
        : null
      : (signInCopy.listStoppedReasons as Record<string, string | undefined>)[by] ?? null;
  return reason ? signInCopy.queueListStoppedLine(reason) : signInCopy.queueListStopped;
}

/**
 * Queues whose "everything went in" moment was already told in this app run. Module state, so a tab switch or a
 * remount never tells it twice; the record itself is forgotten after the Undo window.
 */
const told = new Set<string>();

/**
 * The ended queues the first read of this app run found that an earlier run already showed as a row (seenQueues):
 * they are cleared (see staleQueueIds) instead of coming back after every restart. One that ended unseen, in the
 * background or before Maglev was opened, is not in it and keeps its row. Null until that first read.
 */
let carriedIds: Set<string> | null = null;

export interface VideoWork {
  queues: VideoQueue[];
  jobs: VideoJob[];
  /** Queue ids with a call in flight: their buttons are off until it returns. */
  busy: Readonly<Record<string, boolean>>;
  /** Queue ids whose "Try with my account" the engine refused. */
  retryRefused: Readonly<Record<string, boolean>>;
  dismiss: (id: string) => Promise<void>;
  cancel: (id: string) => Promise<void>;
  stop: (id: string) => Promise<void>;
  undo: (id: string) => Promise<void>;
  tryWithAccount: (id: string) => Promise<void>;
  /** A finished playlist runs its failed videos again in the same list; what went in stays. */
  retryFailed: (id: string) => Promise<void>;
  stopAccount: (id: string) => Promise<void>;
}

/**
 * Playlist queues, link batches and shared-video jobs, read every few seconds while Transfers is in front. The lists
 * come from the native side, so on a build without it (an error from the bridge) there is nothing.
 *
 * [onAllAdded] runs once per queue that ended with everything in, with whether this screen saw it adding: that is
 * the toast and, when it was seen, the train. [endedInView] is true for one that started and ended between two reads
 * while Transfers stayed focused: Kotlin may have skipped its "Added …" notice for the screen, so the toast says it.
 * Such a queue never becomes a row. [othersAdding] is true while another batch or playlist is still on the bar.
 */
export function useVideoWork(onAllAdded: (q: VideoQueue, sawItAdding: boolean, endedInView: boolean, othersAdding: boolean) => void): VideoWork {
  const [queues, setQueues] = useState<VideoQueue[]>([]);
  const [jobs, setJobs] = useState<VideoJob[]>([]);
  const [retryRefused, setRetryRefused] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState<Record<string, boolean>>({});
  const [rerender, setRerender] = useState(0);
  const live = useRef<Set<string>>(new Set());
  const busyQueues = useRef(false);
  /** Queues seen removing what Undo took back: "Removed" is told only when one is seen finishing. */
  const removing = useRef<Set<string>>(new Set());
  const onAllAddedRef = useRef(onAllAdded);
  onAllAddedRef.current = onAllAdded;
  /** Each focus of Transfers gets a new number; [on] is false while another screen is in front. */
  const focus = useRef({ n: 0, on: false });
  /** The queue ids of the last read applied, and the focus it was made in. */
  const lastRead = useRef<{ n: number; on: boolean; ids: Set<string> } | null>(null);
  /** Reads overlap (the poll and a button's own read): only one started after the last applied may apply. */
  const readSeq = useRef(0);
  const appliedSeq = useRef(0);
  /** When the current run of failed reads began; null after a good read. */
  const failingSince = useRef<number | null>(null);
  const { showNotice } = useEngineActions();

  useEffect(() => {
    void refreshBatchUndoTimeout();
  }, []);

  const load = useCallback(async () => {
    const seq = ++readSeq.current;
    const res = await maglevEngine.videoWorkList();
    // An older read that comes back after a newer one would put back what the newer one already moved past.
    if (seq < appliedSeq.current) return;
    appliedSeq.current = seq;
    // A failed read keeps what the last good one showed: emptying the lists for one read would make every adding item
    // leave and come back as new, which brings back a message bar the person swiped away. Reads that keep failing
    // past the grace mean the engine is gone, so the lists clear instead of showing work that no longer runs.
    if (!res.ok) {
      const now = Date.now();
      if (failingSince.current == null) failingSince.current = now;
      if (now - failingSince.current > FAILED_READS_CLEAR_MS) {
        live.current = new Set();
        busyQueues.current = false;
        setQueues([]);
        setJobs([]);
      }
      return;
    }
    failingSince.current = null;
    const wasLive = live.current;
    const prev = lastRead.current;
    const at = { ...focus.current };
    const watched = !!prev && prev.on && at.on && prev.n === at.n;
    lastRead.current = { ...at, ids: new Set(res.queues.map((q) => q.id)) };
    const ended = res.queues.filter(endedWithProblems);
    if (!carriedIds) {
      const seenBefore = seenQueues();
      carriedIds = new Set(ended.filter((q) => seenBefore.has(q.id)).map((q) => q.id));
    }
    // The rows this read puts on Transfers are seen; on the next app run they are old news.
    if (at.on) markSeenQueues(ended.map((q) => q.id), new Set(res.queues.map((q) => q.id)));
    live.current = new Set(res.queues.filter(queueLive).map((q) => q.id));
    busyQueues.current = res.queues.some((q) => q.state === 'running' || q.state === 'undoing');
    for (const q of res.queues) {
      if (q.state === 'undoing') removing.current.add(q.id);
      else if (q.state === 'undone' && removing.current.delete(q.id)) showNotice({ message: linkBatchCopy.summaryUndone });
      if (told.has(q.id) || !queueAllAdded(q)) continue;
      told.add(q.id);
      // An Undo says "Removed …" itself; only a real "everything went in" is told.
      if (q.state !== 'undone') {
        const othersAdding = res.queues.some((o) => o.id !== q.id && (queueLive(o) || o.state === 'undoing'));
        onAllAddedRef.current(q, wasLive.has(q.id), watched && !wasLive.has(q.id) && !(prev?.ids.has(q.id) ?? false), othersAdding);
      }
    }
    // A "failed" job whose code is DUPLICATE is left from a build that treated "already in Transfers" as a failure.
    // It is no failure: forget it (which also takes its notice down), so its red line never stays across restarts.
    const stale = res.jobs.filter((j) => j.state === 'failed' && j.code === 'DUPLICATE');
    for (const j of stale) void maglevEngine.videoWorkDismiss(j.id);
    setQueues(res.queues);
    setJobs(stale.length ? res.jobs.filter((j) => !stale.includes(j)) : res.jobs);
  }, [showNotice]);

  useFocusEffect(
    useCallback(() => {
      let alive = true;
      let timer: ReturnType<typeof setTimeout> | undefined;
      focus.current = { n: focus.current.n + 1, on: true };
      const tick = async () => {
        await load();
        if (alive) timer = setTimeout(() => void tick(), busyQueues.current ? BUSY_POLL_MS : POLL_MS);
      };
      void tick();
      return () => {
        alive = false;
        focus.current = { ...focus.current, on: false };
        if (timer) clearTimeout(timer);
      };
    }, [load]),
  );

  const dismiss = useCallback(
    async (id: string) => {
      await maglevEngine.videoWorkDismiss(id);
      await load();
    },
    [load],
  );

  // A queue that went in whole is forgotten after the same wait Undo gets, counted from the first poll that sees it
  // with no Undo left, so the toast's Undo always finds the saved batch and the record never stays for good.
  const settledAt = useRef<Record<string, number>>({});
  useEffect(() => {
    const now = Date.now();
    const seen = settledAt.current;
    const wait = batchUndoWindowMs();
    let next: number | null = null;
    for (const q of queues) {
      if (!queueAllAdded(q) || batchCanUndo(q, now)) {
        delete seen[q.id];
        continue;
      }
      const since = (seen[q.id] ??= now);
      if (now - since >= wait) {
        delete seen[q.id];
        void dismiss(q.id);
      } else {
        const left = since + wait - now;
        next = next === null ? left : Math.min(next, left);
      }
    }
    // The earliest Undo window ending re-renders too, so a row's Undo goes on time without waiting for a poll.
    for (const q of queues) {
      if (batchCanUndo(q, now)) {
        const left = (q.createdAt as number) + batchUndoWindowMs() - now;
        next = next === null ? left : Math.min(next, left);
      }
    }
    if (next === null) return;
    const timer = setTimeout(() => setRerender((n) => n + 1), Math.max(0, next) + 50);
    return () => clearTimeout(timer);
  }, [queues, rerender, dismiss]);

  // Rows that are stale (see staleQueueIds) are forgotten for good, once each, so none piles up under a newer one.
  const clearing = useRef<Set<string>>(new Set());
  useEffect(() => {
    for (const id of staleQueueIds(queues, carriedIds ?? new Set(), Date.now())) {
      if (clearing.current.has(id)) continue;
      clearing.current.add(id);
      void dismiss(id).finally(() => clearing.current.delete(id));
    }
  }, [queues, dismiss]);

  const withBusy = useCallback(async (id: string, run: () => Promise<void>) => {
    setBusy((b) => ({ ...b, [id]: true }));
    try {
      await run();
    } finally {
      setBusy((b) => ({ ...b, [id]: false }));
    }
  }, []);

  const cancel = useCallback((id: string) => withBusy(id, async () => {
        await maglevEngine.videoWorkCancel(id);
        await load();
      }), [load, withBusy]);
  const stop = useCallback((id: string) => withBusy(id, async () => {
        await maglevEngine.videoQueueStop(id);
        await load();
      }), [load, withBusy]);
  // Undo always ends on something the person can see. An accepted request only starts the removal on the native side
  // (the bar shows "Removing…"), so "Removed …" is told by load() when the batch is seen done; a refused request says
  // why, with Try again, since the batch's downloads keep running after a failed Undo. Once the batch's window has
  // ended the request is not sent: the saved batch may already be forgotten, so the engine would accept and do nothing,
  // and Try again could never work. That says the links stay, with no Try again.
  const undoRef = useRef<(id: string) => Promise<void>>(async () => {});
  const queuesRef = useRef(queues);
  queuesRef.current = queues;
  const undo = useCallback(
    (id: string) =>
      withBusy(id, async () => {
        const q = queuesRef.current.find((o) => o.id === id);
        if (q && q.state !== 'undoing' && q.state !== 'undone' && !batchCanUndo(q, Date.now())) {
          showNotice({ message: messageBarCopy.notices.undoEnded, error: true });
          return;
        }
        const res = await maglevEngine.linkQueueUndo(id).catch(() => ({ ok: false as const, code: undefined }));
        if (res.ok) removing.current.add(id);
        await load();
        if (res.ok) return;
        // INVALID_STATE: this list can't be undone at all, so Try again would be refused the same way.
        if (res.code === 'INVALID_STATE') showNotice({ message: messageBarCopy.notices.undoEnded, error: true });
        else showNotice({ message: messageBarCopy.notices.undoFailed, actionLabel: messageBarCopy.tryAgain, onAction: () => void undoRef.current(id), error: true }, UNDO_BASE_MS);
      }),
    [load, withBusy, showNotice],
  );
  undoRef.current = undo;
  // The list stays as it is; the entries left read without your account unless the site is listed.
  const stopAccount = useCallback(
    (id: string) => withBusy(id, async () => {
        await maglevEngine.videoQueueStopAccount(id);
        await load();
      }),
    [load, withBusy],
  );
  const tryWithAccount = useCallback(
    (id: string) =>
      withBusy(id, async () => {
        const res = await maglevEngine.videoQueueRetryWithAccount(id);
        setRetryRefused((r) => ({ ...r, [id]: !res.ok }));
        await load();
      }),
    [load, withBusy],
  );

  const retryFailed = useCallback(
    (id: string) =>
      withBusy(id, async () => {
        const res = await maglevEngine.videoQueueRetryFailed(id, null);
        setRetryRefused((r) => ({ ...r, [id]: !res.ok }));
        await load();
      }),
    [load, withBusy],
  );

  return { queues, jobs, busy, retryRefused, dismiss, cancel, stop, undo, tryWithAccount, stopAccount, retryFailed };
}
