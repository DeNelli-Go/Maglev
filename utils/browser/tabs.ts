/**
 * Browser tabs and tab groups: pure state. No React, no native imports.
 *
 * `tabs` is kept in creation order (that order is the saved `position`); the switcher shows it newest first. A group's
 * order is the order its tabs have in `tabs`. Every function returns a new state and never changes the one it was given.
 *
 * Groups follow specs/tab-groups: a group always has at least one tab (a change that empties one deletes it), a tab's
 * group always exists, a private tab only ever joins a private group and a normal tab a normal one, and group ids are
 * random and never reused, so a tab held by Undo can't land in a stranger's group.
 */

/** At most this many tabs have a native view: the active one and the two most recently active. */
export const MAX_LIVE = 3;
/** Opening a tab beyond this many shows a notice and opens nothing. */
export const MAX_TABS = 50;

/** `closing` only appears on the tabs inside an undo payload. */
export type TabState = 'live' | 'asleep' | 'closing';

export type Tab = {
  id: string;
  /** '' for a blank tab. */
  url: string;
  title: string;
  /** The tab that opened this one, or null. Back closes the tab and returns to its opener (see `backTarget`). */
  opener: string | null;
  /** ms since epoch of the last time the tab was active. Decides which live tab sleeps first. */
  lastActive: number;
  state: TabState;
  /** The group this tab is in, or null. */
  group: string | null;
  /** Opened while private browsing was on. Fixed when the tab opens; decides which groups it may join. */
  private: boolean;
};

/** Chrome's nine group colours, in Chrome's picker order. The values live in constants/theme.ts `groupColors`. */
export const GROUP_COLORS = ['blue', 'purple', 'pink', 'red', 'orange', 'yellow', 'green', 'cyan', 'grey'] as const;
export type GroupColor = (typeof GROUP_COLORS)[number];
/** A group name is at most this many characters. */
export const GROUP_NAME_MAX = 40;

export type TabGroup = {
  id: string;
  /** '' when unnamed: the screen shows the tab count instead. */
  name: string;
  color: GroupColor;
  /** Made while private browsing was on (or around a private tab). Never saved. */
  private: boolean;
};

export type TabsState = { tabs: Tab[]; activeId: string; groups: TabGroup[] };

/** What a saved tab looks like in the `tabs` table. */
export type TabRow = { id: string; url: string; title: string; position: number; opener: string | null; lastActive: number; group: string | null };
/** What a saved group looks like in the `tab_groups` table. */
export type GroupRow = { id: string; name: string; color: string; position: number };

/**
 * Injected so tests are deterministic. `private`: private browsing is on, so a blank tab made to start or to replace
 * closed tabs is private (and may join private groups).
 */
export type TabsEnv = { now: number; newId?: () => string; private?: boolean };

let counter = 0;
/** Default id: time plus a counter plus a random part. Unique within and across runs. */
const defaultNewId = (): string => `t${Date.now().toString(36)}${(counter++).toString(36)}${Math.random().toString(36).slice(2, 6)}`;

const idOf = (env: TabsEnv) => (env.newId ?? defaultNewId)();
/** Group ids come from the same random source as tab ids, with their own prefix. */
const groupIdOf = (env: TabsEnv) => `g${idOf(env)}`;

const blank = (id: string, now: number, opener: string | null = null, state: TabState = 'live', priv = false): Tab => ({
  id,
  url: '',
  title: '',
  opener,
  lastActive: now,
  state,
  group: null,
  private: priv,
});

/** One blank, live, active tab, in no group. Private while private browsing is on. */
export function createTabsState(env: TabsEnv, priv = env.private === true): TabsState {
  const id = idOf(env);
  return { tabs: [blank(id, env.now, null, 'live', priv)], activeId: id, groups: [] };
}

/** The groups of a state (an older state built without groups has none). */
export const groupsOf = (s: TabsState): TabGroup[] => s.groups ?? [];
export const getGroup = (s: TabsState, id: string | null | undefined): TabGroup | undefined => (id ? groupsOf(s).find((g) => g.id === id) : undefined);
const isPrivateTab = (t: Tab): boolean => t.private === true;
/** The tabs of a group in group order. */
export const groupTabs = (s: TabsState, groupId: string): Tab[] => s.tabs.filter((t) => t.group === groupId);
/** A tab may join a group only when both are private or both are normal. */
export const kindsMatch = (t: Tab, g: TabGroup): boolean => isPrivateTab(t) === (g.private === true);

/** A known colour, or grey (an old or broken saved value). */
export function toGroupColor(v: unknown): GroupColor {
  return (GROUP_COLORS as readonly unknown[]).includes(v) ? (v as GroupColor) : 'grey';
}
const cleanName = (name: unknown): string => (typeof name === 'string' ? Array.from(name.trim()).slice(0, GROUP_NAME_MAX).join('') : '');

/** The colour a new group starts with: the first of the nine no group uses, else blue. */
export function nextGroupColor(s: TabsState): GroupColor {
  const used = new Set(groupsOf(s).map((g) => g.color));
  return GROUP_COLORS.find((c) => !used.has(c)) ?? 'blue';
}

/** A group record as it sat in the list, for Undo. */
export type HeldGroup = { group: TabGroup; index: number };

/**
 * Deletes the groups left with no tab, and puts every tab whose group is gone in no group. Returns the deleted groups
 * with the index each had, so Undo can make them again.
 */
function settleGroups(s: TabsState): { state: TabsState; dead: HeldGroup[] } {
  const groups = groupsOf(s);
  const used = new Set(s.tabs.map((t) => t.group).filter((g): g is string => !!g));
  const dead = groups.map((group, index) => ({ group, index })).filter(({ group }) => !used.has(group.id));
  const alive = new Set(groups.filter((g) => used.has(g.id)).map((g) => g.id));
  const strays = s.tabs.some((t) => t.group && !alive.has(t.group));
  if (dead.length === 0 && !strays && s.groups) return { state: s, dead };
  return {
    state: {
      ...s,
      tabs: strays ? s.tabs.map((t) => (t.group && !alive.has(t.group) ? { ...t, group: null } : t)) : s.tabs,
      groups: groups.filter((g) => alive.has(g.id)),
    },
    dead,
  };
}

export const getTab = (s: TabsState, id: string): Tab | undefined => s.tabs.find((t) => t.id === id);
export const activeTab = (s: TabsState): Tab => getTab(s, s.activeId) ?? s.tabs[0];
export const liveTabs = (s: TabsState): Tab[] => s.tabs.filter((t) => t.state === 'live');
/** Switcher order: newest created first. */
export const switcherOrder = (s: TabsState): Tab[] => [...s.tabs].reverse();
export const isBlank = (t: Tab): boolean => t.url === '';

/** Puts the least recently active live tabs to sleep until at most MAX_LIVE are live. The active tab never sleeps. */
function enforceLive(s: TabsState): TabsState {
  let tabs = s.tabs;
  let live = tabs.filter((t) => t.state === 'live');
  while (live.length > MAX_LIVE) {
    const victim = live.filter((t) => t.id !== s.activeId).sort((a, b) => a.lastActive - b.lastActive)[0];
    if (!victim) break;
    tabs = tabs.map((t) => (t.id === victim.id ? { ...t, state: 'asleep' as const } : t));
    live = tabs.filter((t) => t.state === 'live');
  }
  return tabs === s.tabs ? s : { ...s, tabs };
}

export type OpenResult = { state: TabsState; id: string | null; result: 'ok' | 'cap' };

/**
 * New tab. Foreground (default): live and active. `background: true`: asleep, nothing switches.
 * At MAX_TABS nothing opens and `result` is 'cap' (the screen shows the cap notice).
 */
export type OpenOpts = {
  url?: string;
  title?: string;
  opener?: string | null;
  background?: boolean;
  /** Opened while private browsing is on. */
  private?: boolean;
  /** Join this group. Ignored when the group is gone or of the other kind (the tab then opens in no group). */
  group?: string | null;
};

/**
 * New tab. Foreground (default): live and active. `background: true`: asleep, nothing switches.
 * At MAX_TABS nothing opens and `result` is 'cap' (the screen shows the cap notice).
 */
export function openTab(s: TabsState, opts: OpenOpts, env: TabsEnv): OpenResult {
  if (s.tabs.length >= MAX_TABS) return { state: s, id: null, result: 'cap' };
  const id = idOf(env);
  const priv = opts.private === true;
  const g = getGroup(s, opts.group);
  const tab: Tab = {
    ...blank(id, env.now, opts.opener ?? null, opts.background ? 'asleep' : 'live', priv),
    url: opts.url ?? '',
    title: opts.title ?? '',
    group: g && g.private === priv ? g.id : null,
  };
  const tabs = [...s.tabs, tab];
  const groups = groupsOf(s);
  if (opts.background) return { state: { ...s, tabs, groups }, id, result: 'ok' };
  return { state: enforceLive({ tabs, activeId: id, groups }), id, result: 'ok' };
}

/** Switches to a tab, waking it when asleep. An unknown id changes nothing. */
export function selectTab(s: TabsState, id: string, env: TabsEnv): TabsState {
  if (!getTab(s, id)) return s;
  const tabs = s.tabs.map((t) => (t.id === id ? { ...t, state: 'live' as const, lastActive: env.now } : t));
  return enforceLive({ ...s, tabs, activeId: id, groups: groupsOf(s) });
}

/** The page of a tab changed (url or title). Only provided fields change. */
export function updateTab(s: TabsState, id: string, patch: { url?: string; title?: string }): TabsState {
  if (!getTab(s, id)) return s;
  return { ...s, tabs: s.tabs.map((t) => (t.id === id ? { ...t, ...(patch.url !== undefined ? { url: patch.url } : {}), ...(patch.title !== undefined ? { title: patch.title } : {}) } : t)) };
}

/** What Undo needs to put closed tabs back. */
export type UndoClose = {
  /** The closed tabs, state 'closing', with the index each had. */
  closed: { tab: Tab; index: number }[];
  /** The tab that was active before the close. */
  previousActiveId: string;
  /** Set when the close left a fresh blank tab behind; Undo removes it. */
  blankId: string | null;
  /** The whole record of every group the close deleted (name, colour, kind, place), so Undo makes it again as it was. */
  groups: HeldGroup[];
  /** Set by the tab store: an Undo from before private browsing turned on or off does nothing. */
  epoch?: number;
};

export type CloseResult = { state: TabsState; undo: UndoClose | null };

const closing = (t: Tab): Tab => ({ ...t, state: 'closing' });

/**
 * Closes a tab. When it was active, the opener (if it still exists) or else the most recently active tab becomes active.
 * Closing the last tab leaves one blank tab. `undo` is null for an unknown id.
 */
export function closeTab(s: TabsState, id: string, env: TabsEnv): CloseResult {
  return closeMany(s, [id], env);
}

/**
 * Closes the given tabs. When the active one goes, the opener of the active tab (if it is still open) or else the most
 * recently active tab becomes active. Closing every tab leaves one blank tab. A group the close empties is deleted, and
 * its whole record goes into the Undo payload. `undo` is null when none of the ids is open.
 */
function closeMany(s: TabsState, ids: string[], env: TabsEnv): CloseResult {
  const gone = new Set(ids);
  const closed = s.tabs.map((tab, index) => ({ tab, index })).filter(({ tab }) => gone.has(tab.id));
  if (closed.length === 0) return { state: s, undo: null };
  const rest = s.tabs.filter((t) => !gone.has(t.id));
  const settled = settleGroups({ ...s, tabs: rest });
  const undo: UndoClose = {
    closed: closed.map(({ tab, index }) => ({ tab: closing(tab), index })),
    previousActiveId: s.activeId,
    blankId: null,
    groups: settled.dead,
  };
  if (rest.length === 0) {
    const fresh = createTabsState(env);
    undo.blankId = fresh.activeId;
    return { state: fresh, undo };
  }
  if (!gone.has(s.activeId)) return { state: settled.state, undo };
  const was = getTab(s, s.activeId);
  const next = (was?.opener && rest.find((t) => t.id === was.opener)) || [...rest].sort((a, b) => b.lastActive - a.lastActive)[0];
  return { state: selectTab({ ...settled.state, activeId: next.id }, next.id, env), undo };
}

/** Closes every tab and every group, and leaves one blank tab. */
export function closeAll(s: TabsState, env: TabsEnv): CloseResult {
  const fresh = createTabsState(env);
  return {
    state: fresh,
    undo: {
      closed: s.tabs.map((tab, index) => ({ tab: closing(tab), index })),
      previousActiveId: s.activeId,
      blankId: fresh.activeId,
      groups: groupsOf(s).map((group, index) => ({ group, index })),
    },
  };
}

/** "Delete group": closes its tabs and deletes it. Undo brings back the group (same name, colour, order) and its tabs. */
export function deleteGroup(s: TabsState, groupId: string, env: TabsEnv): CloseResult {
  if (!getGroup(s, groupId)) return { state: s, undo: null };
  return closeMany(s, groupTabs(s, groupId).map((t) => t.id), env);
}

/** Puts held group records back at their places, skipping any that exist. */
function putBackGroups(groups: TabGroup[], held: HeldGroup[]): TabGroup[] {
  const out = [...groups];
  for (const { group, index } of [...held].sort((a, b) => a.index - b.index)) {
    if (out.some((g) => g.id === group.id)) continue;
    out.splice(Math.min(index, out.length), 0, group);
  }
  return out;
}

/**
 * Undo: puts the closed tabs back where they were. The previous active tab is active again when it came back,
 * and wakes. Closed tabs return asleep, except the one that becomes active. The blank tab a close-all or
 * close-last left behind goes away, but only while it is still blank.
 */
export function undoClose(s: TabsState, undo: UndoClose, env: TabsEnv): TabsState {
  // The blank tab goes only while it is still blank; a tab the user typed into is kept.
  const tabs = undo.blankId ? s.tabs.filter((t) => !(t.id === undo.blankId && isBlank(t))) : [...s.tabs];
  // The groups the close deleted come back whole. A tab whose group is gone by now (ungrouped meanwhile) comes back in
  // no group, and one whose group is of the other kind too.
  const groups = putBackGroups(groupsOf(s), undo.groups ?? []);
  const have = new Set(tabs.map((t) => t.id));
  for (const { tab, index } of [...undo.closed].sort((a, b) => a.index - b.index)) {
    if (have.has(tab.id) || tabs.length >= MAX_TABS) continue;
    const g = groups.find((x) => x.id === tab.group);
    tabs.splice(Math.min(index, tabs.length), 0, { ...tab, state: 'asleep', group: g && kindsMatch(tab, g) ? g.id : null });
  }
  if (tabs.length === 0) return createTabsState(env);
  const restoredActive = tabs.some((t) => t.id === undo.previousActiveId) && undo.closed.some((c) => c.tab.id === undo.previousActiveId);
  const activeId = restoredActive ? undo.previousActiveId : tabs.some((t) => t.id === s.activeId) ? s.activeId : tabs[tabs.length - 1].id;
  // A group whose tabs could not come back (the tab cap) is not made again empty.
  const settled = settleGroups({ tabs, activeId, groups }).state;
  return selectTab(settled, activeId, env);
}

// ---- groups ----

/** What Undo needs after "Added to <name>.": the tab, the group it was in, and the group the move emptied. */
export type UndoMove = {
  tabId: string;
  /** The group the tab was in, or null. */
  from: string | null;
  /** The whole record of the group the move deleted (it had no other tab), if any. */
  groups: HeldGroup[];
  epoch?: number;
};

export type MoveResult = { state: TabsState; undo: UndoMove | null };

/** Sets one tab's group and deletes the group it emptied. */
function moveTab(s: TabsState, tabId: string, groupId: string | null): MoveResult {
  const tab = getTab(s, tabId);
  if (!tab || (tab.group ?? null) === groupId) return { state: s, undo: null };
  const settled = settleGroups({ ...s, tabs: s.tabs.map((t) => (t.id === tabId ? { ...t, group: groupId } : t)) });
  return { state: settled.state, undo: { tabId, from: tab.group ?? null, groups: settled.dead } };
}

/** "Add tab to group", an existing group. Only a group of the tab's own kind; anything else changes nothing. */
export function addToGroup(s: TabsState, tabId: string, groupId: string): MoveResult {
  const tab = getTab(s, tabId);
  const g = getGroup(s, groupId);
  if (!tab || !g || !kindsMatch(tab, g)) return { state: s, undo: null };
  return moveTab(s, tabId, groupId);
}

export type GroupMeta = { name?: string; color?: GroupColor };

const newGroup = (s: TabsState, meta: GroupMeta, priv: boolean, env: TabsEnv): TabGroup => ({
  id: groupIdOf(env),
  name: cleanName(meta.name),
  color: meta.color ? toGroupColor(meta.color) : nextGroupColor(s),
  private: priv,
});

/** "Add tab to group", then "New group": a new group of the tab's own kind, with the tab in it. */
export function addToNewGroup(s: TabsState, tabId: string, meta: GroupMeta, env: TabsEnv): MoveResult & { groupId: string | null } {
  const tab = getTab(s, tabId);
  if (!tab) return { state: s, undo: null, groupId: null };
  const g = newGroup(s, meta, isPrivateTab(tab), env);
  const r = moveTab({ ...s, groups: [...groupsOf(s), g] }, tabId, g.id);
  return { ...r, groupId: g.id };
}

/**
 * "New tab group" in the Tabs list menu: a new group with one new blank tab in it, opened in the background (the
 * group page shows next). Nothing happens at the tab cap.
 */
export function createGroup(s: TabsState, meta: GroupMeta & { private?: boolean }, env: TabsEnv): OpenResult & { groupId: string | null } {
  if (s.tabs.length >= MAX_TABS) return { state: s, id: null, result: 'cap', groupId: null };
  const g = newGroup(s, meta, meta.private === true, env);
  const r = openTab({ ...s, groups: [...groupsOf(s), g] }, { background: true, private: g.private, group: g.id }, env);
  return { ...r, groupId: g.id };
}

/**
 * "Open in new tab in group": a background tab in the opener's group. When the opener has no group, a new group is
 * made of the opener and the new tab. A normal opener while private browsing is on gets nothing (the row is hidden).
 */
export function openInGroup(
  s: TabsState,
  openerId: string,
  url: string,
  opts: { private: boolean; meta?: GroupMeta },
  env: TabsEnv,
): OpenResult & { groupId: string | null } {
  const opener = getTab(s, openerId);
  if (!opener || isPrivateTab(opener) !== opts.private) return { state: s, id: null, result: 'ok', groupId: null };
  if (s.tabs.length >= MAX_TABS) return { state: s, id: null, result: 'cap', groupId: null };
  let cur = s;
  let groupId = opener.group ?? null;
  if (!getGroup(cur, groupId)) {
    const made = addToNewGroup(cur, openerId, opts.meta ?? {}, env);
    cur = made.state;
    groupId = made.groupId;
  }
  const r = openTab(cur, { url, opener: openerId, background: true, private: opts.private, group: groupId }, env);
  return { ...r, groupId };
}

/** Undo after "Added to <name>.": the tab goes back to its old group (made again when the move had deleted it), or to no group. */
export function undoMove(s: TabsState, undo: UndoMove): TabsState {
  const tab = getTab(s, undo.tabId);
  if (!tab) return s;
  const groups = putBackGroups(groupsOf(s), undo.groups ?? []);
  const back = groups.find((g) => g.id === undo.from);
  const target = back && kindsMatch(tab, back) ? back.id : null;
  const tabs = s.tabs.map((t) => (t.id === undo.tabId ? { ...t, group: target } : t));
  return settleGroups({ ...s, tabs, groups }).state;
}

/** "Remove from group": the tab stays open in no group. The group goes when it was its last tab. */
export function removeFromGroup(s: TabsState, tabId: string): TabsState {
  return moveTab(s, tabId, null).state;
}

/** "Ungroup": every tab of the group stays open in no group, and the group goes. */
export function ungroup(s: TabsState, groupId: string): TabsState {
  if (!getGroup(s, groupId)) return s;
  return settleGroups({ ...s, tabs: s.tabs.map((t) => (t.group === groupId ? { ...t, group: null } : t)) }).state;
}

/** Rename or recolour a group. */
export function updateGroup(s: TabsState, groupId: string, meta: GroupMeta): TabsState {
  if (!getGroup(s, groupId)) return s;
  return {
    ...s,
    groups: groupsOf(s).map((g) =>
      g.id === groupId
        ? { ...g, ...(meta.name !== undefined ? { name: cleanName(meta.name) } : {}), ...(meta.color !== undefined ? { color: toGroupColor(meta.color) } : {}) }
        : g,
    ),
  };
}

/**
 * Moves a tab to `to` (0-based, in group order) inside its group. The group's tabs keep the places they take in
 * `tabs`; only their order among those places changes.
 */
export function moveInGroup(s: TabsState, tabId: string, to: number): TabsState {
  const tab = getTab(s, tabId);
  if (!tab?.group) return s;
  const members = groupTabs(s, tab.group);
  const from = members.findIndex((t) => t.id === tabId);
  const dest = Math.max(0, Math.min(members.length - 1, Math.round(to)));
  if (from < 0 || from === dest || !Number.isFinite(dest)) return s;
  const order = [...members];
  order.splice(from, 1);
  order.splice(dest, 0, tab);
  let i = 0;
  return { ...s, tabs: s.tabs.map((t) => (t.group === tab.group ? order[i++] : t)) };
}

/**
 * The tabs a sideways swipe on the address bar moves among, in strip order. Inside a group: that group's tabs, so a
 * swipe never leaves it. Outside: the tabs in no group, in creation order, so a swipe never drops you into a group.
 * Both cases put newer tabs to the right, like Chrome: swiping left (finger moving left) reaches the newer tab.
 * The Tabs list is the only place that shows newest first.
 */
export function swipeStrip(s: TabsState): Tab[] {
  const g = getGroup(s, getTab(s, s.activeId)?.group);
  if (g) return groupTabs(s, g.id);
  return s.tabs.filter((t) => !getGroup(s, t.group));
}

/** The group of the tab on screen, or null. The bottom strip shows exactly while this is not null. */
export function activeGroup(s: TabsState): TabGroup | null {
  return getGroup(s, getTab(s, s.activeId)?.group) ?? null;
}

export type SwitcherEntry = { kind: 'tab'; tab: Tab } | { kind: 'group'; group: TabGroup; tabs: Tab[] };

/** The Tabs list: newest first, and a group as one entry in the place of its newest tab. */
export function switcherEntries(s: TabsState): SwitcherEntry[] {
  const out: SwitcherEntry[] = [];
  const seen = new Set<string>();
  for (const tab of switcherOrder(s)) {
    const g = getGroup(s, tab.group);
    if (!g) out.push({ kind: 'tab', tab });
    else if (!seen.has(g.id)) {
      seen.add(g.id);
      out.push({ kind: 'group', group: g, tabs: groupTabs(s, g.id) });
    }
  }
  return out;
}

/** The groups "Add tab to group" offers for a tab: only those of its own kind. */
export function pickerGroups(s: TabsState, tabId: string): TabGroup[] {
  const tab = getTab(s, tabId);
  return tab ? groupsOf(s).filter((g) => kindsMatch(tab, g)) : [];
}

/** The answer to Android back after the page has nothing to go back to. */
export type BackTarget = 'goBack' | { closeAndSwitchTo: string } | 'leave';

/** Back in the page while it can go back; then close the tab and switch to its opener when that opener still exists; else leave. */
export function backTarget(s: TabsState, tabId: string, canGoBack: boolean): BackTarget {
  if (canGoBack) return 'goBack';
  const tab = getTab(s, tabId);
  if (tab?.opener && getTab(s, tab.opener)) return { closeAndSwitchTo: tab.opener };
  return 'leave';
}

/** The rows to save. Addresses that aren't http(s) (a blank tab) save as ''. Private groups are never saved. */
export function toRows(s: TabsState): { rows: TabRow[]; activeId: string; groups: GroupRow[] } {
  const saved = groupsOf(s).filter((g) => !g.private);
  const ids = new Set(saved.map((g) => g.id));
  return {
    rows: s.tabs.map((t, position) => ({
      id: t.id,
      url: /^https?:\/\//i.test(t.url) ? t.url : '',
      title: t.title,
      position,
      opener: t.opener,
      lastActive: t.lastActive,
      group: t.group && ids.has(t.group) ? t.group : null,
    })),
    activeId: s.activeId,
    groups: saved.map((g, position) => ({ id: g.id, name: g.name, color: g.color, position })),
  };
}

/**
 * Rebuilds the tabs from saved rows: every tab asleep, the saved active one woken. No usable rows means one blank tab.
 * Unknown active id falls back to the most recently active row. Openers that no longer exist become null. Rows beyond MAX_TABS are dropped.
 */
export function restoreTabs(rows: TabRow[], activeId: string | null, env: TabsEnv, groupRows: GroupRow[] = []): TabsState {
  const valid = rows.filter((r) => r && typeof r.id === 'string' && r.id !== '').sort((a, b) => a.position - b.position);
  const seen = new Set<string>();
  const unique = valid.filter((r) => (seen.has(r.id) ? false : (seen.add(r.id), true))).slice(0, MAX_TABS);
  if (unique.length === 0) return createTabsState(env);
  // Repairs what an old or broken database may hold: a tab whose group is missing loses its group, a group with no tab
  // is dropped (settleGroups), an unknown colour reads as grey.
  const gseen = new Set<string>();
  const groups: TabGroup[] = (Array.isArray(groupRows) ? groupRows : [])
    .filter((g) => g && typeof g.id === 'string' && g.id !== '' && !gseen.has(g.id) && (gseen.add(g.id), true))
    .sort((a, b) => (Number(a.position) || 0) - (Number(b.position) || 0))
    .map((g) => ({ id: g.id, name: cleanName(g.name), color: toGroupColor(g.color), private: false }));
  const tabs: Tab[] = unique.map((r) => ({
    id: r.id,
    url: r.url ?? '',
    title: r.title ?? '',
    opener: r.opener && seen.has(r.opener) && r.opener !== r.id ? r.opener : null,
    lastActive: Number(r.lastActive) || 0,
    state: 'asleep',
    group: typeof r.group === 'string' && gseen.has(r.group) ? r.group : null,
    private: false,
  }));
  const active = (activeId && tabs.find((t) => t.id === activeId)) || [...tabs].sort((a, b) => b.lastActive - a.lastActive)[0];
  return selectTab(settleGroups({ tabs, activeId: active.id, groups }).state, active.id, env);
}
