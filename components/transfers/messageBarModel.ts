import type { PixelIconName } from '../PixelIcon';

/** What a message bar item asks for: the setting, the fix, or the offer's two answers. */
export interface MessageAction {
  label: string;
  onPress: () => void;
  /** A call for this item is in flight: one tap at a time. */
  disabled?: boolean;
}

export type MessageTone = 'neutral' | 'download' | 'warning' | 'danger';

/** One thing that holds, which is not one download. */
export interface MessageItem {
  /** Stable while it is the same thing: a key the bar was dismissed with stays hidden until it leaves. */
  key: string;
  tone: MessageTone;
  icon: PixelIconName;
  /** Its words in the folded line. */
  short: string;
  title: string;
  body?: string;
  actions: MessageAction[];
}

/**
 * The bar shows while the train plays, or while any item holds that was not held when you swiped it away.
 * Then it shows every item, not only the new one: the line is the whole picture.
 */
export function barShown(items: readonly MessageItem[], dismissed: ReadonlySet<string>, arriving: boolean): boolean {
  return arriving || items.some((i) => !dismissed.has(i.key));
}

/** The keys a swipe hides: everything the bar holds now, on top of what was hidden before. */
export function dismissAll(dismissed: ReadonlySet<string>, items: readonly MessageItem[]): Set<string> {
  return new Set([...dismissed, ...items.map((i) => i.key)]);
}

/**
 * Undo of one swipe: shows again only the keys that swipe hid, and keeps every other key as it is now. Putting back
 * the whole set from before the swipe would be wrong: a key that left after the swipe and came back is new, and the
 * old set would hide it again.
 */
export function undoDismiss(dismissed: ReadonlySet<string>, hidden: readonly string[]): ReadonlySet<string> {
  const kept = [...dismissed].filter((k) => !hidden.includes(k));
  return kept.length === dismissed.size ? dismissed : new Set(kept);
}

/** Forgets keys that no longer hold, so the same thing coming back later is new and brings the bar back. */
export function nextDismissed(dismissed: ReadonlySet<string>, items: readonly MessageItem[]): ReadonlySet<string> {
  const keys = new Set(items.map((i) => i.key));
  const kept = [...dismissed].filter((k) => keys.has(k));
  return kept.length === dismissed.size ? dismissed : new Set(kept);
}

/** The folded line: each item's short words, in order. The bar ellipsizes it. */
export function summaryLine(items: readonly MessageItem[]): string {
  return items.map((i) => i.short).join(' · ');
}

/** An adding item's key, one per batch or playlist: a new batch is a new thing, even while another is still adding. */
export function addingKey(queueId: string): string {
  return 'adding:' + queueId;
}

/*
 * What the swipe hid, for the app run: module state, so a tab switch or a remount never brings a dismissed bar back.
 * The screen prunes it with nextDismissed on every change of items.
 */
let dismissedKeys: ReadonlySet<string> = new Set();
const listeners = new Set<() => void>();

export function getDismissed(): ReadonlySet<string> {
  return dismissedKeys;
}

export function setDismissed(next: ReadonlySet<string>): void {
  if (next === dismissedKeys) return;
  dismissedKeys = next;
  listeners.forEach((l) => l());
}

export function subscribeDismissed(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
