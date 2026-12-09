import { useMemo } from 'react';
import { browserTabs } from '../../constants/copy';
import { getGroup, type GroupMeta } from '../../utils/browser/tabs';
import type { useTabs } from './useTabs';

const G = browserTabs.groups;

type Notice = { message: string; actionLabel?: string; onAction?: () => void };

/** The group actions the Tabs list and the group page call, with their notices ("Deleted Work.", "Added to Work."). */
export function useGroupActions(tabs: ReturnType<typeof useTabs>, showNotice: (n: Notice, ms?: number) => void, undoMs: number) {
  const { ref, createGroup, deleteGroup, undo, addToGroup, addToNewGroup, undoMove, removeFromGroup, ungroup, updateGroup, moveInGroup } = tabs;
  return useMemo(() => {
    const nameOf = (id: string | null) => {
      const s = ref.current;
      return (s && getGroup(s, id)?.name) || '';
    };
    return {
      /** "New tab group": the group's id, or null at the tab cap (the cap notice shows). */
      createGroup(meta: GroupMeta): string | null {
        const r = createGroup(meta);
        if (r.result === 'cap') showNotice({ message: browserTabs.capNotice }, 4000);
        return r.groupId;
      },
      /** Closes its tabs and deletes it. Undo brings the whole group back. */
      deleteGroup(groupId: string): void {
        const name = nameOf(groupId);
        const u = deleteGroup(groupId);
        if (!u) return;
        showNotice({ message: G.deleted(name), actionLabel: browserTabs.undo, onAction: () => undo(u) }, undoMs);
      },
      addToGroup(tabId: string, groupId: string): void {
        const u = addToGroup(tabId, groupId);
        if (!u) return;
        showNotice({ message: G.added(nameOf(groupId)), actionLabel: browserTabs.undo, onAction: () => undoMove(u) }, undoMs);
      },
      addToNewGroup(tabId: string, meta: GroupMeta): void {
        const r = addToNewGroup(tabId, meta);
        if (!r.undo) return;
        const u = r.undo;
        showNotice({ message: G.added(nameOf(r.groupId)), actionLabel: browserTabs.undo, onAction: () => undoMove(u) }, undoMs);
      },
      removeFromGroup,
      ungroup,
      updateGroup,
      moveInGroup,
    };
  }, [ref, createGroup, deleteGroup, undo, addToGroup, addToNewGroup, undoMove, removeFromGroup, ungroup, updateGroup, moveInGroup, showNotice, undoMs]);
}

export type GroupActions = ReturnType<typeof useGroupActions>;
