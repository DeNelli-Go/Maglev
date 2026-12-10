import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Linking } from 'react-native';
import { useRouter } from 'expo-router';
import { maglevEngine, type ActiveBlock } from 'maglev-engine';
import { PLAYLIST_COPY as C, linkBatchCopy as BC, messageBarCopy as copy, networkCopy, signInCopy, workRowCopy } from '../../constants/copy';
import { clipboardCopy, clipboardLabel } from '../../constants/clipboardCopy';
import { useEngineActions } from '../../context/EngineContext';
import { useSettings } from '../../context/SettingsContext';
import { reasonForBlock, visibleBlocks } from '../../utils/blocks/reasons';
import { useMinuteTick } from '../../utils/blocks/useMinuteTick';
import { boostStripModel } from '../../utils/boost';
import type { LowSpaceWarning } from './lowSpace';
import { addingKey, barShown, dismissAll, forgetIn, hideable, getDismissed, nextDismissed, setDismissed, stepCounts, subscribeDismissed, undoDismiss, type MessageAction, type MessageItem } from './messageBarModel';
import { useBoostStatus } from './useBoostStatus';
import { UNDO_BASE_MS } from '../../utils/undoWindow';
import { batchCanUndo, batchDone, queueLive, type VideoWork } from './useVideoWork';

/** How often a counting-up adding line moves to its next number. */
const STEP_MS = 120;

/** The adding counts as the bar shows them: each steps toward the polled count (stepCounts). */
function useCountUp(targets: Readonly<Record<string, number>>): Readonly<Record<string, number>> {
  const [shown, setShown] = useState<Readonly<Record<string, number>>>(targets);
  const key = JSON.stringify(targets);
  useEffect(() => {
    const next = stepCounts(shown, targets);
    if (next === shown) return;
    const timer = setTimeout(() => setShown(next), STEP_MS);
    return () => clearTimeout(timer);
    // key stands for targets: a new object with the same counts changes nothing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shown, key]);
  // What the bar draws now: a new count at its value, and never above what the poll read.
  const out: Record<string, number> = {};
  for (const [id, t] of Object.entries(targets)) out[id] = Math.min(shown[id] ?? t, t);
  return out;
}

export interface MessageBarInputs {
  /** Batches and playlists: each one adding is an item with Stop adding, Undo and Show details. */
  work: VideoWork;
  blocks: readonly ActiveBlock[];
  /** Only transfers that aren't finished are held by rules, low space or Boost; with none, those items say nothing. */
  hasTransfers: boolean;
  hasUnfinished: boolean;
  hasSeedEligible: boolean;
  lowSpace: LowSpaceWarning | null;
  onFreeSpace: () => void;
  /** A downloading link that Boost left on one connection. */
  oneConnection: boolean;
  /** The copied link to offer, or null. */
  clip: string | null;
  onAddClip: () => void;
  onDismissClip: () => void;
  /** The train is playing on the bar. */
  arriving: boolean;
}

export interface MessageBarState {
  items: MessageItem[];
  rail: number | null;
  shown: boolean;
  /** The adding item is on screen right now (not swiped away): a batch ending now may play the train. */
  addingVisible: boolean;
  /** Hides [keys] (what the bar held when the swipe ended), or everything hideable it holds now. */
  dismiss: (keys?: readonly string[]) => void;
}

/**
 * Everything that holds and is not one download, as message bar items, in the bar's order: adding (one per batch or
 * playlist, with its buttons; the list has no card for it), storage, what holds transfers, Boost, the copied link.
 * Also the rail and whether the bar shows (see messageBarModel.ts).
 */
export function useMessageBar(p: MessageBarInputs): MessageBarState {
  // Each input on its own, so the items below are rebuilt when one of them changes, not on every render of the screen
  // (the inputs object is new each time).
  const { lowSpace, hasTransfers, hasUnfinished, hasSeedEligible, onFreeSpace, oneConnection, clip, onAddClip, onDismissClip, blocks } = p;
  const { stop, stopAccount, undo } = p.work;
  const router = useRouter();
  const { settings } = useSettings();
  const { showNotice, dismissNotice } = useEngineActions();
  const [boost, readBoost] = useBoostStatus(settings.network.boost.enabled);
  const shownBlocks = useMemo(
    () => (hasTransfers ? visibleBlocks(blocks, { hasUnfinished, hasSeedEligible }) : []),
    [blocks, hasTransfers, hasUnfinished, hasSeedEligible],
  );
  // A schedule's "Resumes at" must not show a time that has passed.
  const now = useMinuteTick(shownBlocks.some((b) => b.tag === 'schedule'));

  const { queues, busy } = p.work;
  const live = useMemo(() => queues.filter(queueLive), [queues]);
  // Adding, or taking back what Undo removes: both stay on the bar until they end.
  const working = useMemo(() => queues.filter((q) => queueLive(q) || q.state === 'undoing'), [queues]);
  const counts = useCountUp(Object.fromEntries(live.map((q) => [q.id, batchDone(q)])));
  const done = live.reduce((n, q) => n + (counts[q.id] ?? 0), 0);
  const total = live.reduce((n, q) => n + q.total, 0);
  const rail = live.length && total > 0 ? done / total : null;
  const countsKey = JSON.stringify(counts);
  // Undo goes when the batch's window ends: the ids that still offer it, so the items change then and not only on a poll.
  const undoable = working.filter((q) => batchCanUndo(q, Date.now())).map((q) => q.id).join(',');

  const items = useMemo(() => {
    const out: MessageItem[] = [];
    const can = new Set(undoable.split(','));
    working.forEach((q, at) => {
      const off = !!busy[q.id];
      const details = { label: C.showDetails, onPress: () => router.push({ pathname: '/choose-videos', params: { queue: q.id } } as never), disabled: off };
      if (q.state === 'undoing') {
        out.push({ key: addingKey(q.id), tone: 'neutral', icon: 'download', short: BC.line.removing, title: BC.line.removing, actions: [] });
        return;
      }
      const n = counts[q.id] ?? batchDone(q);
      // A batch behind another that is still running hasn't started: it waits its turn.
      const turn = q.state === 'running' && n === 0 && working.slice(0, at).some((o) => o.state === 'running');
      const short = copy.adding(n, q.total, q.batch ? 'links' : 'videos');
      const actions: MessageAction[] = [{ label: C.stopAdding, onPress: () => void stop(q.id), disabled: off }];
      if (q.usesAccount) actions.push({ label: signInCopy.queueStopAccount, onPress: () => void stopAccount(q.id), disabled: off });
      if (can.has(q.id)) actions.push({ label: BC.undo, onPress: () => void undo(q.id), disabled: off });
      actions.push(details);
      out.push({
        key: addingKey(q.id),
        tone: 'download',
        icon: 'download',
        short,
        title: short,
        body: q.state === 'waitingNetwork' ? BC.line.waitingWifi : turn ? BC.line.waitingTurn : undefined,
        actions,
      });
    });
    const held: MessageItem[] = shownBlocks.map((b) => {
      const r = reasonForBlock(b, undefined, now);
      const s = r.setting;
      return {
        key: b.tag === 'storage_full' ? 'storage' : 'block:' + b.tag,
        tone: b.tag === 'storage_full' ? 'danger' : 'warning',
        icon: b.tag === 'storage_full' ? 'storage' : b.tag === 'schedule' ? 'schedule' : 'rule',
        short: r.title,
        title: r.title,
        body: r.body,
        actions: s ? [{ label: s.label, onPress: () => router.push(s.route as never) }] : [],
      };
    });
    // The measured warning joins the storage entry, so there is one storage item, not two.
    if (lowSpace && hasUnfinished && hasTransfers) {
      const storage: MessageItem = {
        key: 'storage',
        tone: 'danger',
        icon: 'storage',
        short: copy.lowSpace,
        title: lowSpace.title,
        body: lowSpace.body,
        actions: [{ label: workRowCopy.freeSpace, onPress: onFreeSpace }],
      };
      const at = held.findIndex((e) => e.key === 'storage');
      if (at >= 0) held[at] = storage;
      else held.unshift(storage);
    }
    out.push(...held);
    const model = hasTransfers ? boostStripModel(settings.network.boost.enabled, boost, oneConnection) : null;
    if (model) {
      const c = networkCopy.boost;
      const label = model.button === 'stop' ? c.stop : model.button === 'changeLimit' ? c.changeLimit : c.openSettings;
      const press = () => {
        if (model.button === 'stop') void maglevEngine.boostStop().then(readBoost, readBoost);
        else if (model.button === 'changeLimit') router.push({ pathname: '/settings/speed', params: { focus: 'speed-boost-limit' } } as never);
        else if (model.button === 'openSettings') void Linking.openSettings();
      };
      out.push({
        // One key for every Boost state: boosting, waiting and stopping are the same thing on the bar, so a flip
        // between them doesn't count as new and bring back everything a swipe hid.
        key: 'boost',
        tone: 'neutral',
        icon: model.icon,
        short: model.title,
        title: model.title,
        body: [model.speed, model.line].filter(Boolean).join(' ') || undefined,
        actions: model.button ? [{ label, onPress: press }] : [],
      });
    }
    if (clip) {
      out.push({
        key: 'clip:' + clip,
        tone: 'neutral',
        icon: 'clipboard',
        short: copy.copiedLink,
        title: clipboardCopy.title,
        body: clipboardLabel(clip),
        actions: [
          { label: clipboardCopy.download, onPress: onAddClip },
          { label: clipboardCopy.notNow, onPress: onDismissClip },
        ],
      });
    }
    return out;
    // countsKey stands for counts, a new object every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [working, busy, undoable, countsKey, shownBlocks, now, stop, stopAccount, undo, lowSpace, hasUnfinished, hasTransfers, onFreeSpace, oneConnection, clip, onAddClip, onDismissClip, router, settings.network.boost.enabled, boost, readBoost]);

  const dismissed = useSyncExternalStore(subscribeDismissed, getDismissed, getDismissed).keys;
  const keys = items.map((i) => i.key).join('\n');
  // A key gone for longer than the grace is forgotten, so the same thing coming back later is new; one that flickers
  // out for a read is not. A timer reads again when the next gone key's grace ends.
  const [graceEnd, setGraceEnd] = useState(0);
  useEffect(() => {
    const now = Date.now();
    const next = nextDismissed(getDismissed(), items, now);
    setDismissed(next);
    const wait = forgetIn(next, now);
    if (wait === null) return;
    const timer = setTimeout(() => setGraceEnd((n) => n + 1), wait + 20);
    return () => clearTimeout(timer);
    // keys stands for items here: only a change in what holds matters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [keys, graceEnd]);

  const itemsRef = useRef(items);
  itemsRef.current = items;
  const dismiss = useCallback((swiped?: readonly string[]) => {
    const before = getDismissed();
    // Only what the bar held when the finger lifted: an item that came during the fly-off is new and must show.
    const at = swiped ? new Set(swiped) : null;
    // A danger or adding item is never hidden (hideable), so a swipe with only those left hides nothing.
    const hidden = itemsRef.current
      .filter(hideable)
      .map((i) => i.key)
      .filter((k) => !before.keys.has(k) && (!at || at.has(k)));
    // Nothing new to hide: no toast, so there is never an Undo that does nothing.
    if (hidden.length === 0) return;
    setDismissed(dismissAll(before, hidden));
    // Kept for the whole Undo window: a batch ending right after the swipe must not swap this toast for its own.
    showNotice(
      {
        message: copy.notices.hidden,
        actionLabel: copy.undo,
        onAction: () => {
          setDismissed(undoDismiss(getDismissed(), hidden));
          dismissNotice();
        },
        keep: true,
      },
      UNDO_BASE_MS,
    );
  }, [showNotice, dismissNotice]);

  // What the bar draws: every item, except what a swipe hid while a danger item keeps the bar up on its own.
  const drawn = useMemo(() => items.filter((i) => !dismissed.has(i.key)), [items, dismissed]);
  const addingVisible = drawn.some((i) => i.key.startsWith('adding:'));
  return {
    items: drawn,
    rail: addingVisible ? rail : null,
    shown: barShown(items, dismissed, p.arriving),
    addingVisible,
    dismiss,
  };
}
