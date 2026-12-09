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
  /** Stable while it is the same thing: a key the bar was dismissed with stays hidden until it leaves for good. */
  key: string;
  tone: MessageTone;
  icon: PixelIconName;
  /** Its words in the folded line. */
  short: string;
  title: string;
  body?: string;
  actions: MessageAction[];
}

/** How long a hidden key may be gone before it is forgotten: a read that failed once, or Boost idle between two files. */
export const ABSENCE_GRACE_MS = 3000;

/**
 * What the swipe hid: the keys, and for each one the poll no longer sees, since when. A key is forgotten only once it
 * has been gone for ABSENCE_GRACE_MS, so one that flickers out and back is the same thing, not a new one.
 */
export interface Dismissed {
  keys: ReadonlySet<string>;
  goneAt: Readonly<Record<string, number>>;
}

export const NOTHING_HIDDEN: Dismissed = { keys: new Set(), goneAt: {} };

/**
 * The bar shows while the train plays, or while any item holds that was not held when you swiped it away.
 * Then it shows every item, not only the new one: the line is the whole picture.
 */
export function barShown(items: readonly MessageItem[], dismissed: ReadonlySet<string>, arriving: boolean): boolean {
  return arriving || items.some((i) => !dismissed.has(i.key));
}

/**
 * A swipe never hides a danger item: storage full stops every download, so the bar keeps saying why while it holds.
 * Nor links being added: their item holds the only Stop adding, Stop using my account and Show details while they run.
 * Such an item is never in the dismissed set, so its coming doesn't bring back what the swipe hid either.
 */
export function hideable(item: MessageItem): boolean {
  return item.tone !== 'danger' && !item.key.startsWith('adding:');
}

/** The keys a swipe hides ([keys], already left to hideable ones) on top of what was hidden before. */
export function dismissAll(dismissed: Dismissed, keys: readonly string[]): Dismissed {
  return { keys: new Set([...dismissed.keys, ...keys]), goneAt: dismissed.goneAt };
}

/**
 * Undo of one swipe: shows again only the keys that swipe hid, and keeps every other key as it is now. Putting back
 * the whole set from before the swipe would be wrong: a key that left after the swipe and came back is new, and the
 * old set would hide it again.
 */
export function undoDismiss(dismissed: Dismissed, hidden: readonly string[]): Dismissed {
  const kept = [...dismissed.keys].filter((k) => !hidden.includes(k));
  if (kept.length === dismissed.keys.size) return dismissed;
  const goneAt: Record<string, number> = {};
  for (const k of kept) if (dismissed.goneAt[k] !== undefined) goneAt[k] = dismissed.goneAt[k];
  return { keys: new Set(kept), goneAt };
}

/**
 * Forgets keys that have been gone for ABSENCE_GRACE_MS, so the same thing coming back later is new and brings the
 * bar back; one back sooner is still hidden. And when something new holds, the bar is back with every item on it, so
 * nothing stays hidden: a copied link shown again beside a new batch must not vanish when that batch ends (the model's
 * StaysWhileHeld).
 */
export function nextDismissed(dismissed: Dismissed, items: readonly MessageItem[], now: number): Dismissed {
  if (dismissed.keys.size === 0) return dismissed;
  if (items.some((i) => hideable(i) && !dismissed.keys.has(i.key))) return NOTHING_HIDDEN;
  const held = new Set(items.map((i) => i.key));
  let changed = false;
  const keys: string[] = [];
  const goneAt: Record<string, number> = {};
  for (const k of dismissed.keys) {
    const since = dismissed.goneAt[k];
    if (held.has(k)) {
      keys.push(k);
      if (since !== undefined) changed = true;
      continue;
    }
    if (since === undefined) changed = true;
    const from = since ?? now;
    if (now - from >= ABSENCE_GRACE_MS) {
      changed = true;
      continue;
    }
    keys.push(k);
    goneAt[k] = from;
  }
  return changed ? { keys: new Set(keys), goneAt } : dismissed;
}

/** How long until the next gone key is due to be forgotten, or null when none is gone. */
export function forgetIn(dismissed: Dismissed, now: number): number | null {
  const times = Object.values(dismissed.goneAt);
  if (times.length === 0) return null;
  return Math.max(0, Math.min(...times) + ABSENCE_GRACE_MS - now);
}

/**
 * One step of the adding counts toward what the last poll read, so "Adding 3 of 20" moves a link at a time instead of
 * jumping by a poll's worth. A count seen for the first time, or one that went down (a new batch, a retry), takes its
 * value at once; one far behind (Transfers was away) moves in larger steps so it catches up within about a second.
 * Returns [shown] itself when every count is there.
 */
export function stepCounts(shown: Readonly<Record<string, number>>, targets: Readonly<Record<string, number>>): Readonly<Record<string, number>> {
  let changed = Object.keys(shown).length !== Object.keys(targets).length;
  const next: Record<string, number> = {};
  for (const [id, target] of Object.entries(targets)) {
    const cur = shown[id];
    const value = cur === undefined || cur > target ? target : cur + Math.min(target - cur, Math.max(1, Math.ceil((target - cur) / 8)));
    if (value !== cur) changed = true;
    next[id] = value;
  }
  return changed ? next : shown;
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
 * The screen prunes it with nextDismissed on every change of items, and again when a gone key's grace ends.
 */
let dismissedKeys: Dismissed = NOTHING_HIDDEN;
const listeners = new Set<() => void>();

export function getDismissed(): Dismissed {
  return dismissedKeys;
}

export function setDismissed(next: Dismissed): void {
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
