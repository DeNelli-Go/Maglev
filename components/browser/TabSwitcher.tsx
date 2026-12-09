import React, { useEffect, useMemo, useRef, useState } from 'react';
import { BackHandler, FlatList, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme } from '../../context/ThemeContext';
import { ThemeColors, radius, spacing, touch, type } from '../../constants/theme';
import { browserTabs } from '../../constants/copy';
import { haptic } from '../../constants/haptics';
import { hostOf } from '../../utils/browserUrl';
import {
  getGroup,
  getTab,
  groupTabs,
  isBlank,
  nextGroupColor,
  pickerGroups,
  type SwitcherEntry,
  type Tab,
  type TabGroup,
  type TabsState,
} from '../../utils/browser/tabs';
import { Button, IconButton, ListRow, PressableScale, Sheet } from '../ui';
import { afterSheetCloses } from './FloatingSheet';
import { GroupDot, colourName, groupTitle } from './groupParts';
import { GroupPage } from './GroupPage';
import { GroupPicker } from './GroupPicker';
import { GroupSheet } from './GroupSheet';
import { TabMenu } from './TabMenu';
import type { GroupActions } from './useGroupActions';

const G = browserTabs.groups;

export interface TabSwitcherProps {
  state: TabsState;
  /** Newest first, a group as one entry (`switcherEntries`). */
  entries: SwitcherEntry[];
  activeId: string;
  onSelect: (id: string) => void;
  onClose: (id: string) => void;
  /** A new tab, in `groupId` when given ("+" on a group page). */
  onNewTab: (groupId?: string) => void;
  onCloseAll: () => void;
  /** Leaves the switcher without choosing. */
  onDismiss: () => void;
  /** Opens straight on this group's page (the strip's group button); Back then leaves the switcher. */
  initialGroup?: string | null;
  groups: GroupActions;
  /** False for a tab that may never join a group (a sign-in tab). */
  canGroup: (tabId: string) => boolean;
}

export const titleOf = (t: Tab): string => t.title || (isBlank(t) ? browserTabs.switcher.blankTitle : hostOf(t.url) || t.url);

/** The hosts of a group's first tabs, for the second line of its card. */
function hostsOf(tabs: Tab[]): string {
  const hosts = [...new Set(tabs.map((t) => (isBlank(t) ? '' : hostOf(t.url))).filter(Boolean))].slice(0, 4);
  return hosts.length ? hosts.join(', ') : browserTabs.switcher.blankTitle;
}

type SheetState =
  | null
  | { mode: 'create'; tabId: string | null }
  | { mode: 'edit'; groupId: string; focus: 'name' | 'colour' };

/** The full-screen tab list, and the group page over it. The parent unmounts it when closed. */
export function TabSwitcher({ state, entries, activeId, onSelect, onClose, onNewTab, onCloseAll, onDismiss, initialGroup, groups, canGroup }: TabSwitcherProps) {
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const insets = useSafeAreaInsets();
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<any>(null);
  const [page, setPage] = useState<string | null>(initialGroup ?? null);
  const [tabMenu, setTabMenu] = useState<string | null>(null);
  const [picker, setPicker] = useState<string | null>(null);
  const [sheet, setSheet] = useState<SheetState>(null);
  const dotRef = useRef<any>(null);
  const titleRef = useRef<any>(null);

  const pageGroup = getGroup(state, page);
  // The group went (deleted, emptied, ungrouped): back to the list, or out when the page was opened from the strip.
  useEffect(() => {
    if (page && !pageGroup) {
      if (initialGroup) onDismiss();
      else setPage(null);
    }
  }, [page, pageGroup, initialGroup, onDismiss]);

  const back = () => {
    if (initialGroup) onDismiss();
    else setPage(null);
  };
  // Android back on a group page opened from the list goes back to the list. Added after the screen's own handler, so
  // it runs first.
  useEffect(() => {
    if (!page || initialGroup) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      setPage(null);
      return true;
    });
    return () => sub.remove();
  }, [page, initialGroup]);

  const menuTab = tabMenu ? getTab(state, tabMenu) : undefined;
  const pickerTab = picker ? getTab(state, picker) : undefined;
  const editGroup = sheet?.mode === 'edit' ? getGroup(state, sheet.groupId) : undefined;
  const sheetInitial = editGroup ? { name: editGroup.name, color: editGroup.color } : { name: '', color: nextGroupColor(state) };

  const submitSheet = (meta: { name?: string; color?: TabGroup['color'] }) => {
    const cur = sheet;
    setSheet(null);
    if (!cur) return;
    if (cur.mode === 'edit') groups.updateGroup(cur.groupId, meta);
    else if (cur.tabId) groups.addToNewGroup(cur.tabId, meta);
    else {
      const id = groups.createGroup(meta);
      if (id) setPage(id);
    }
  };

  const renderTab = (item: Tab) => {
    const title = titleOf(item);
    const host = isBlank(item) ? '' : hostOf(item.url);
    const active = item.id === activeId;
    return (
      <View style={[styles.row, styles.tabRow, active && styles.rowActive]}>
        <PressableScale
          onPress={() => {
            haptic('select');
            onSelect(item.id);
          }}
          onLongPress={() => {
            haptic('tap');
            setTabMenu(item.id);
          }}
          accessibilityRole="button"
          accessibilityLabel={host && host !== title ? `${title}, ${host}` : title}
          accessibilityState={{ selected: active }}
          accessibilityActions={canGroup(item.id) ? [{ name: 'longpress', label: G.addToGroup }] : []}
          onAccessibilityAction={(e) => {
            if (e.nativeEvent.actionName === 'longpress') setTabMenu(item.id);
          }}
          style={[styles.rowMain, styles.tabMain]}
        >
          {/* One line: the title takes the room and ends in "…", the host sits after it at up to 40% of the row. */}
          <View style={styles.tabLine}>
            <Text style={styles.title} numberOfLines={1}>
              {title}
            </Text>
            {host ? (
              <Text style={styles.host} numberOfLines={1}>
                {host}
              </Text>
            ) : null}
          </View>
        </PressableScale>
        <IconButton
          icon="close"
          accessibilityLabel={browserTabs.switcher.closeTabLabel(title)}
          onPress={() => {
            haptic('tap');
            onClose(item.id);
          }}
        />
      </View>
    );
  };

  const renderGroup = (group: TabGroup, tabs: Tab[]) => {
    const active = tabs.some((t) => t.id === activeId);
    const title = groupTitle(group, tabs.length);
    return (
      <View style={[styles.row, active && styles.rowActive]}>
        <PressableScale
          onPress={() => {
            haptic('select');
            setPage(group.id);
          }}
          accessibilityRole="button"
          accessibilityLabel={G.cardLabel(group.name, tabs.length, colourName(group))}
          accessibilityState={{ selected: active }}
          style={styles.rowMain}
        >
          <View style={styles.groupLine}>
            <GroupDot group={group} />
            <Text style={styles.groupName} numberOfLines={1}>
              {title}
            </Text>
            {group.name ? <Text style={styles.count}>{G.count(tabs.length)}</Text> : null}
          </View>
          <Text style={styles.host} numberOfLines={1}>
            {hostsOf(tabs)}
          </Text>
        </PressableScale>
        <IconButton
          icon="close"
          accessibilityLabel={G.deleteGroupLabel(group.name)}
          onPress={() => {
            haptic('warn');
            groups.deleteGroup(group.id);
          }}
        />
      </View>
    );
  };

  return (
    <View style={[styles.root, { paddingTop: insets.top, paddingBottom: insets.bottom }]}>
      <View style={styles.header}>
        <IconButton icon="back" accessibilityLabel="Close" onPress={onDismiss} />
        <Text style={styles.heading} numberOfLines={1} accessibilityRole="header">
          {browserTabs.switcher.title}
        </Text>
        <Button label={browserTabs.switcher.newTab} icon="plus" variant="secondary" onPress={() => onNewTab()} />
        <IconButton icon="more" accessibilityLabel={browserTabs.switcher.menuLabel} pressableRef={menuRef} onPress={() => setMenuOpen(true)} />
      </View>
      <FlatList
        data={entries}
        keyExtractor={(e) => (e.kind === 'tab' ? e.tab.id : e.group.id)}
        extraData={activeId}
        contentContainerStyle={styles.list}
        renderItem={({ item }) => (item.kind === 'tab' ? renderTab(item.tab) : renderGroup(item.group, item.tabs))}
      />
      <Sheet visible={menuOpen} onClose={() => setMenuOpen(false)} title={browserTabs.switcher.menuLabel} returnFocusRef={menuRef}>
        <ListRow
          icon="grid-3x2"
          title={G.newGroup}
          onPress={() => {
            setMenuOpen(false);
            haptic('select');
            afterSheetCloses(() => setSheet({ mode: 'create', tabId: null }));
          }}
        />
        <ListRow
          icon="trash"
          title={browserTabs.switcher.closeAll}
          destructive
          onPress={() => {
            setMenuOpen(false);
            haptic('warn');
            onCloseAll();
          }}
        />
      </Sheet>
      {pageGroup ? (
        <GroupPage
          group={pageGroup}
          tabs={groupTabs(state, pageGroup.id)}
          activeId={activeId}
          onBack={back}
          onSelect={onSelect}
          onCloseTab={onClose}
          onNewTab={() => onNewTab(pageGroup.id)}
          onRename={() => setSheet({ mode: 'edit', groupId: pageGroup.id, focus: 'name' })}
          onChangeColour={() => setSheet({ mode: 'edit', groupId: pageGroup.id, focus: 'colour' })}
          onUngroup={() => groups.ungroup(pageGroup.id)}
          onDelete={() => groups.deleteGroup(pageGroup.id)}
          onTabMenu={setTabMenu}
          onMove={groups.moveInGroup}
          onRemove={groups.removeFromGroup}
          dotRef={dotRef}
          titleRef={titleRef}
        />
      ) : null}
      <TabMenu
        visible={!!menuTab}
        title={menuTab ? titleOf(menuTab) : ''}
        grouped={!!getGroup(state, menuTab?.group)}
        canGroup={!!menuTab && canGroup(menuTab.id)}
        onAddToGroup={() => {
          const id = tabMenu;
          setTabMenu(null);
          afterSheetCloses(() => setPicker(id));
        }}
        onRemoveFromGroup={() => {
          if (tabMenu) groups.removeFromGroup(tabMenu);
          setTabMenu(null);
        }}
        onCloseTab={() => {
          if (tabMenu) onClose(tabMenu);
          setTabMenu(null);
        }}
        onClose={() => setTabMenu(null)}
      />
      <GroupPicker
        visible={!!pickerTab}
        tabTitle={pickerTab ? titleOf(pickerTab) : ''}
        groups={pickerTab ? pickerGroups(state, pickerTab.id).map((group) => ({ group, count: groupTabs(state, group.id).length })) : []}
        currentId={pickerTab?.group ?? null}
        onPick={(groupId) => {
          if (picker) groups.addToGroup(picker, groupId);
          setPicker(null);
        }}
        onNewGroup={() => {
          const id = picker;
          setPicker(null);
          afterSheetCloses(() => setSheet({ mode: 'create', tabId: id }));
        }}
        onClose={() => setPicker(null)}
      />
      <GroupSheet
        visible={sheet !== null && (sheet.mode === 'create' || !!editGroup)}
        mode={sheet?.mode === 'edit' ? 'edit' : 'create'}
        initial={sheetInitial}
        focus={sheet?.mode === 'edit' ? sheet.focus : undefined}
        onSubmit={submitSheet}
        onClose={() => setSheet(null)}
        returnFocusRef={sheet?.mode === 'edit' ? (sheet.focus === 'colour' ? dotRef : titleRef) : undefined}
      />
    </View>
  );
}

const makeStyles = (c: ThemeColors) =>
  StyleSheet.create({
    root: { ...StyleSheet.absoluteFill, backgroundColor: c.bg, zIndex: 10 },
    header: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingHorizontal: spacing.xs, minHeight: 56 },
    heading: { ...type.heading, flex: 1, fontSize: type.size.lg, color: c.text },
    list: { padding: spacing.md, gap: spacing.sm },
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      minHeight: 56,
      paddingLeft: spacing.md,
      paddingRight: spacing.xs,
      backgroundColor: c.surface,
      borderWidth: 1,
      borderColor: c.border,
      borderRadius: radius.md,
    },
    rowActive: { borderColor: c.accent },
    rowMain: { flex: 1, minHeight: 56, justifyContent: 'center', paddingVertical: spacing.sm },
    tabRow: { minHeight: touch.min },
    tabMain: { minHeight: touch.min, paddingVertical: spacing.xs },
    tabLine: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
    title: { ...type.mono, flex: 1, fontSize: type.size.md, color: c.text },
    host: { ...type.body, flexShrink: 0, maxWidth: '40%', fontSize: type.size.sm, color: c.textMuted },
    groupLine: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, minHeight: touch.min / 2 },
    groupName: { ...type.bodyStrong, fontSize: type.size.md, color: c.text, flexShrink: 1 },
    count: { ...type.body, fontSize: type.size.sm, color: c.textMuted },
  });
