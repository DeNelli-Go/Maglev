/**
 * The one tab set. Module-level state with subscribe, wrapping the
 * pure functions in tabs.ts. Every BrowserScreen instance (the Browse tab and the /browser stack route) reads this
 * store, so they always agree. No React and no native imports: the history database, the prefs and the native wipe
 * counter come in through `bindTabStore`, so tests can run it with fakes.
 */
import {
  addToGroup,
  addToNewGroup,
  closeAll as closeAllTabs,
  closeTab,
  createGroup,
  createTabsState,
  deleteGroup,
  getTab,
  moveInGroup,
  openInGroup,
  openTab,
  removeFromGroup,
  restoreTabs,
  selectTab,
  toRows,
  undoClose,
  undoMove,
  ungroup,
  updateGroup,
  updateTab,
  type GroupMeta,
  type GroupRow,
  type OpenOpts,
  type OpenResult,
  type TabRow,
  type TabsState,
  type UndoClose,
  type UndoMove,
} from './tabs.ts';

export type TabStoreDeps = {
  /** Saved tabs and groups, or none. Never throws. */
  load(): Promise<{ tabs: TabRow[]; activeId: string | null; groups?: GroupRow[] }>;
  /** Saves 500 ms after the last call. */
  scheduleSave(rows: TabRow[], activeId: string | null, groups?: GroupRow[]): void;
  /**
   * Saves at once, tabs and groups in one transaction (optional; without it a group change is scheduled and flushed).
   * Used for every change to groups, so a deleted group is off the disk before Android can close Maglev.
   */
  saveNow?(rows: TabRow[], activeId: string | null, groups: GroupRow[]): void;
  /** Writes pending tabs now. */
  flush(): Promise<void>;
  /** Deletes every saved tab and drops pending saves. */
  deleteSaved(): Promise<void>;
  /** The "Save history" setting right now. */
  saveHistory(): boolean;
  /**
   * Private browsing right now (optional). While on, tabs are never saved or restored; turning it on deletes the saved
   * tabs, and turning it off drops the private tabs for one blank tab, so nothing from the session is written later.
   */
  isPrivate?(): boolean;
  /** True for a tab that must never be saved (a sign-in tab: restored, it would have no bar and no cookie note). Optional. */
  isEphemeral?(id: string): boolean;
  /** Calls `fn` after every change to the browser prefs. */
  subscribePrefs(fn: () => void): () => void;
  /** How many times native emptied the history on close. */
  wipeCount(): Promise<number>;
};

const noDeps: TabStoreDeps = {
  load: async () => ({ tabs: [], activeId: null }),
  scheduleSave: () => {},
  flush: async () => {},
  deleteSaved: async () => {},
  saveHistory: () => true,
  subscribePrefs: () => () => {},
  wipeCount: async () => 0,
};

export function createTabStore(initialDeps: TabStoreDeps = noDeps) {
  let deps = initialDeps;
  let state: TabsState | null = null;
  let restoring: Promise<void> | null = null;
  let lastSaveHistory: boolean | null = null;
  let lastPrivate: boolean | null = null;
  const isPriv = () => deps.isPrivate?.() === true;
  // A blank tab the store makes (start, close last, close all) follows private browsing.
  const env = () => ({ now: Date.now(), private: isPriv() });
  let lastWipe: number | null = null;
  const listeners = new Set<() => void>();

  /**
   * Bumped when private browsing turns on or off. An Undo payload carries the epoch it was made in, and one from an
   * earlier epoch does nothing: turning private browsing on or off ends the Undo window.
   */
  let epoch = 0;
  const emit = () => listeners.forEach((l) => l());

  /** Which tab is in which group, and each group's record. Any change to it is saved at once. */
  const groupsChanged = (a: TabsState | null, b: TabsState | null): boolean => {
    if (a === b) return false;
    if (!a || !b) return true;
    if (a.groups !== b.groups) return true;
    if (a.tabs.length !== b.tabs.length) return true;
    return a.tabs.some((t, i) => t.id !== b.tabs[i].id || t.group !== b.tabs[i].group);
  };

  function persist(next: TabsState, now = false): void {
    if (!deps.saveHistory() || isPriv()) return; // memory-only while "Save history" is off or private browsing is on
    const all = toRows(next);
    const rows = deps.isEphemeral ? all.rows.filter((r) => !deps.isEphemeral!(r.id)) : all.rows;
    const activeId = rows.some((r) => r.id === all.activeId) ? all.activeId : rows[0]?.id ?? null;
    // A sign-in tab is never saved, so a group must not be saved through it either.
    const used = new Set(rows.map((r) => r.group).filter(Boolean));
    const groups = all.groups.filter((g) => used.has(g.id));
    if (!now) deps.scheduleSave(rows, activeId, groups);
    else if (deps.saveNow) deps.saveNow(rows, activeId, groups);
    else {
      deps.scheduleSave(rows, activeId, groups);
      void deps.flush();
    }
  }

  function commit(next: TabsState): void {
    const now = groupsChanged(state, next);
    state = next;
    persist(next, now);
    emit();
  }

  const stamp = <T extends { epoch?: number }>(u: T | null): T | null => (u ? { ...u, epoch } : null);

  /** Reacts to the "Save history" setting: off deletes the saved rows, on saves the current tabs again. */
  function onPrefs(): void {
    const priv = isPriv();
    const wasPriv = lastPrivate;
    lastPrivate = priv;
    if (wasPriv !== null && wasPriv !== priv) {
      epoch += 1;
      if (priv) {
        void deps.deleteSaved(); // nothing from before survives next to a private session
      } else if (state) {
        commit(createTabsState(env())); // the private tabs end with the session
      }
      lastSaveHistory = deps.saveHistory();
      return;
    }
    const on = deps.saveHistory();
    if (lastSaveHistory === on) return;
    const was = lastSaveHistory;
    lastSaveHistory = on;
    if (was === null) return;
    if (!on) void deps.deleteSaved();
    else if (state) persist(state);
  }
  let unsubPrefs: (() => void) | null = null;

  const api = {
    /** Replaces the injected pieces (the real ones are bound by components/browser/useTabs.ts). */
    bind(next: TabStoreDeps): void {
      unsubPrefs?.();
      deps = next;
      lastSaveHistory = deps.saveHistory();
      lastPrivate = isPriv();
      unsubPrefs = deps.subscribePrefs(onPrefs);
    },

    getState: (): TabsState | null => state,

    /** Saves the current tabs again. Used after a tab becomes ephemeral, so the row written when it opened is replaced. */
    resave(): void {
      if (state) persist(state);
    },

    subscribe(fn: () => void): () => void {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },

    /** Restores from the saved tabs once per process. Later calls return the same promise. Any failure leaves one blank tab. */
    ensureRestored(): Promise<void> {
      if (state) return Promise.resolve();
      if (!restoring) {
        restoring = (async () => {
          let next: TabsState;
          try {
            // With "Save history" off nothing is read and nothing is written.
            const saved = deps.saveHistory() && !isPriv() ? await deps.load() : { tabs: [], activeId: null, groups: [] };
            next = restoreTabs(saved.tabs, saved.activeId, env(), saved.groups ?? []);
          } catch {
            next = createTabsState(env());
          }
          if (!state) {
            state = next;
            emit();
          }
        })();
      }
      return restoring;
    },

    /**
     * Call when a browser screen mounts. When native emptied the history since the last time JS looked (the activity
     * was finished with "Clear history when Maglev closes" on), the in-memory tabs are stale: one blank tab.
     */
    async checkWipe(): Promise<void> {
      let n: number;
      try {
        n = await deps.wipeCount();
      } catch {
        return;
      }
      if (lastWipe === null) {
        lastWipe = n;
        return;
      }
      if (n === lastWipe) return;
      lastWipe = n;
      if (state) commit(createTabsState(env()));
    },

    /** Opens a tab. Its kind follows private browsing unless `private` says otherwise (a sign-in tab is always normal). */
    open(opts: OpenOpts): OpenResult {
      const cur = state ?? createTabsState(env());
      const r = openTab(cur, { ...opts, private: opts.private ?? isPriv() }, env());
      if (r.result === 'ok' && r.id) commit(r.state);
      return r;
    },
    select(id: string): void {
      if (state) commit(selectTab(state, id, env()));
    },
    update(id: string, patch: { url?: string; title?: string }): void {
      if (state) commit(updateTab(state, id, patch));
    },
    close(id: string): UndoClose | null {
      if (!state) return null;
      const r = closeTab(state, id, env());
      if (r.undo) commit(r.state);
      return stamp(r.undo);
    },
    closeAll(): UndoClose | null {
      if (!state) return null;
      const r = closeAllTabs(state, env());
      commit(r.state);
      return stamp(r.undo);
    },
    undo(payload: UndoClose): void {
      if (state && (payload.epoch ?? epoch) === epoch) commit(undoClose(state, payload, env()));
    },

    // ---- groups (specs/tab-groups) ----

    /** "New tab group": a group with one new tab in it. Its kind follows private browsing. */
    createGroup(meta: GroupMeta): { groupId: string | null; result: 'ok' | 'cap' } {
      const cur = state ?? createTabsState(env());
      const r = createGroup(cur, { ...meta, private: isPriv() }, env());
      if (r.result === 'ok') commit(r.state);
      return { groupId: r.groupId, result: r.result };
    },
    /** "Open in new tab in group" from the tab `openerId`. `meta` names the group made when the opener has none. */
    openInGroup(openerId: string, url: string, meta?: GroupMeta): { id: string | null; groupId: string | null; result: 'ok' | 'cap' } {
      if (!state) return { id: null, groupId: null, result: 'ok' };
      const r = openInGroup(state, openerId, url, { private: isPriv(), meta }, env());
      if (r.result === 'ok' && r.id) commit(r.state);
      return { id: r.id, groupId: r.groupId, result: r.result };
    },
    addToGroup(tabId: string, groupId: string): UndoMove | null {
      if (!state) return null;
      const r = addToGroup(state, tabId, groupId);
      if (r.undo) commit(r.state);
      return stamp(r.undo);
    },
    addToNewGroup(tabId: string, meta: GroupMeta): { undo: UndoMove | null; groupId: string | null } {
      if (!state) return { undo: null, groupId: null };
      const r = addToNewGroup(state, tabId, meta, env());
      if (r.undo) commit(r.state);
      return { undo: stamp(r.undo), groupId: r.undo ? r.groupId : null };
    },
    undoMove(payload: UndoMove): void {
      if (state && (payload.epoch ?? epoch) === epoch) commit(undoMove(state, payload));
    },
    removeFromGroup(tabId: string): void {
      if (state) commit(removeFromGroup(state, tabId));
    },
    ungroup(groupId: string): void {
      if (state) commit(ungroup(state, groupId));
    },
    deleteGroup(groupId: string): UndoClose | null {
      if (!state) return null;
      const r = deleteGroup(state, groupId, env());
      if (r.undo) commit(r.state);
      return stamp(r.undo);
    },
    updateGroup(groupId: string, meta: GroupMeta): void {
      if (state) commit(updateGroup(state, groupId, meta));
    },
    moveInGroup(tabId: string, to: number): void {
      if (state && getTab(state, tabId)) commit(moveInGroup(state, tabId, to));
    },
    flush: (): Promise<void> => deps.flush(),
  };
  return api;
}

/** The process-wide store every screen instance uses. */
export const tabStore = createTabStore();
