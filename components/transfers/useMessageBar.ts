import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import { Linking } from 'react-native';
import { useRouter } from 'expo-router';
import { maglevEngine, type ActiveBlock, type VideoQueue } from 'maglev-engine';
import { linkBatchCopy as BC, messageBarCopy as copy, networkCopy } from '../../constants/copy';
import { clipboardCopy, clipboardLabel } from '../../constants/clipboardCopy';
import { useEngineActions } from '../../context/EngineContext';
import { useSettings } from '../../context/SettingsContext';
import { reasonForBlock, visibleBlocks } from '../../utils/blocks/reasons';
import { useMinuteTick } from '../../utils/blocks/useMinuteTick';
import { boostStripModel } from '../../utils/boost';
import type { LowSpaceWarning } from './lowSpace';
import { addingKey, barShown, dismissAll, getDismissed, nextDismissed, setDismissed, subscribeDismissed, undoDismiss, type MessageItem } from './messageBarModel';
import { useBoostStatus } from './useBoostStatus';
import { batchDone, queueLive } from './useVideoWork';

export interface MessageBarInputs {
  queues: readonly VideoQueue[];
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
  dismiss: () => void;
}

/**
 * Everything that holds and is not one download, as message bar items, in the bar's order: adding, storage, what
 * holds transfers, Boost, the copied link. Also the rail and whether the bar shows (see messageBar.ts).
 */
export function useMessageBar(p: MessageBarInputs): MessageBarState {
  const router = useRouter();
  const { settings } = useSettings();
  const { showNotice } = useEngineActions();
  const [boost, readBoost] = useBoostStatus(settings.network.boost.enabled);
  const shownBlocks = useMemo(
    () => (p.hasTransfers ? visibleBlocks(p.blocks, { hasUnfinished: p.hasUnfinished, hasSeedEligible: p.hasSeedEligible }) : []),
    [p.blocks, p.hasTransfers, p.hasUnfinished, p.hasSeedEligible],
  );
  // A schedule's "Resumes at" must not show a time that has passed.
  const now = useMinuteTick(shownBlocks.some((b) => b.tag === 'schedule'));

  const live = useMemo(() => p.queues.filter(queueLive), [p.queues]);
  const done = live.reduce((n, q) => n + batchDone(q), 0);
  const total = live.reduce((n, q) => n + q.total, 0);
  const rail = live.length && total > 0 ? done / total : null;

  const items = useMemo(() => {
    const out: MessageItem[] = [];
    if (live.length) {
      const noun = live.every((q) => q.batch) ? 'links' : live.every((q) => !q.batch) ? 'videos' : null;
      const short = copy.adding(done, total, noun);
      out.push({
        key: addingKey(live.map((q) => q.id)),
        tone: 'download',
        icon: 'download',
        short,
        title: short,
        body: live.some((q) => q.state === 'waitingNetwork') ? BC.line.waitingWifi : copy.addingBody,
        actions: [],
      });
    }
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
    if (p.lowSpace && p.hasUnfinished && p.hasTransfers) {
      const storage: MessageItem = {
        key: 'storage',
        tone: 'danger',
        icon: 'storage',
        short: copy.lowSpace,
        title: p.lowSpace.title,
        body: p.lowSpace.body,
        actions: [{ label: 'Free up space', onPress: p.onFreeSpace }],
      };
      const at = held.findIndex((e) => e.key === 'storage');
      if (at >= 0) held[at] = storage;
      else held.unshift(storage);
    }
    out.push(...held);
    const model = p.hasTransfers ? boostStripModel(settings.network.boost.enabled, boost, p.oneConnection) : null;
    if (model) {
      const c = networkCopy.boost;
      const label = model.button === 'stop' ? c.stop : model.button === 'changeLimit' ? c.changeLimit : c.openSettings;
      const press = () => {
        if (model.button === 'stop') void maglevEngine.boostStop().then(readBoost, readBoost);
        else if (model.button === 'changeLimit') router.push({ pathname: '/settings/speed', params: { focus: 'speed-boost-limit' } } as never);
        else if (model.button === 'openSettings') void Linking.openSettings();
      };
      out.push({
        key: 'boost:' + model.title,
        tone: 'neutral',
        icon: model.icon,
        short: model.title,
        title: model.title,
        body: [model.speed, model.line].filter(Boolean).join(' ') || undefined,
        actions: model.button ? [{ label, onPress: press }] : [],
      });
    }
    if (p.clip) {
      out.push({
        key: 'clip:' + p.clip,
        tone: 'neutral',
        icon: 'clipboard',
        short: copy.copiedLink,
        title: clipboardCopy.title,
        body: clipboardLabel(p.clip),
        actions: [
          { label: clipboardCopy.download, onPress: p.onAddClip },
          { label: clipboardCopy.notNow, onPress: p.onDismissClip },
        ],
      });
    }
    return out;
  }, [live, done, total, shownBlocks, now, p, router, settings.network.boost.enabled, boost, readBoost]);

  const dismissed = useSyncExternalStore(subscribeDismissed, getDismissed, getDismissed);
  const keys = items.map((i) => i.key).join('\n');
  // A key that no longer holds is forgotten, so the same thing coming back later is new.
  useEffect(() => {
    setDismissed(nextDismissed(getDismissed(), items));
    // keys stands for items here: only a change in what holds matters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [keys]);

  const itemsRef = useRef(items);
  itemsRef.current = items;
  const dismiss = useCallback(() => {
    const before = getDismissed();
    const hidden = itemsRef.current.map((i) => i.key).filter((k) => !before.has(k));
    setDismissed(dismissAll(before, itemsRef.current));
    showNotice(
      {
        message: copy.notices.hidden,
        actionLabel: copy.undo,
        onAction: () => setDismissed(undoDismiss(getDismissed(), hidden)),
      },
      4000,
    );
  }, [showNotice]);

  const adding = items[0]?.key.startsWith('adding:') ? items[0] : null;
  return {
    items,
    rail,
    shown: barShown(items, dismissed, p.arriving),
    addingVisible: !!adding && !dismissed.has(adding.key),
    dismiss,
  };
}
