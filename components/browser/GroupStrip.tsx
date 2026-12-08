import React, { useMemo } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { useTheme } from '../../context/ThemeContext';
import { ThemeColors, radius, spacing, touch, type } from '../../constants/theme';
import { browserTabs } from '../../constants/copy';
import { haptic } from '../../constants/haptics';
import { hostOf } from '../../utils/browserUrl';
import { isBlank, type Tab, type TabGroup } from '../../utils/browser/tabs';
import { IconButton, PressableScale } from '../ui';
import { GroupDot, groupTitle } from './groupParts';
import { titleOf } from './TabSwitcher';

const G = browserTabs.groups;
/** A chip shows at most this many characters of the host. */
const CHIP_CHARS = 14;

export interface GroupStripProps {
  group: TabGroup;
  /** The group's tabs, in group order. */
  tabs: Tab[];
  activeId: string;
  onSelect: (id: string) => void;
  onOpenGroup: () => void;
  onNewTab: () => void;
}

const chipText = (t: Tab): string => {
  const host = isBlank(t) ? browserTabs.switcher.blankTitle : hostOf(t.url) || t.url;
  return host.length > CHIP_CHARS ? `${host.slice(0, CHIP_CHARS - 1)}…` : host;
};

/**
 * The bar at the bottom while the tab on screen is in a group: the group button, the group's tabs as chips, and "+".
 * The screen renders it from the tab on screen after every change (`activeGroup`), never from one handler, so it is gone
 * the moment the tab on screen is not in a group. It appears and goes without animation.
 */
export function GroupStrip({ group, tabs, activeId, onSelect, onOpenGroup, onNewTab }: GroupStripProps) {
  const { colors } = useTheme();
  const s = useMemo(() => makeStyles(colors), [colors]);
  return (
    <View style={s.bar} testID="group-strip">
      <PressableScale
        onPress={() => {
          haptic('select');
          onOpenGroup();
        }}
        accessibilityRole="button"
        accessibilityLabel={G.stripGroupLabel(group.name, tabs.length)}
        style={s.groupButton}
      >
        <GroupDot group={group} />
        <Text style={s.groupName} numberOfLines={1}>
          {groupTitle(group, tabs.length)}
        </Text>
      </PressableScale>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.chips} style={s.scroll}>
        {tabs.map((t) => {
          const active = t.id === activeId;
          const host = isBlank(t) ? '' : hostOf(t.url);
          const title = titleOf(t);
          return (
            <PressableScale
              key={t.id}
              onPress={() => {
                if (active) return;
                haptic('select');
                onSelect(t.id);
              }}
              accessibilityRole="button"
              accessibilityLabel={host && host !== title ? `${title}, ${host}` : title}
              accessibilityState={{ selected: active }}
              style={s.chipTarget}
            >
              <View style={[s.chip, active && s.chipActive]}>
                <Text style={[s.chipText, active && { color: colors.text }]} numberOfLines={1}>
                  {chipText(t)}
                </Text>
              </View>
            </PressableScale>
          );
        })}
      </ScrollView>
      <IconButton icon="plus" accessibilityLabel={G.newTabInLabel(group.name)} onPress={onNewTab} />
    </View>
  );
}

const makeStyles = (c: ThemeColors) =>
  StyleSheet.create({
    bar: {
      flexDirection: 'row',
      alignItems: 'center',
      height: 48,
      backgroundColor: c.surface,
      borderTopWidth: 1,
      borderTopColor: c.border,
      paddingLeft: spacing.xs,
    },
    groupButton: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, minHeight: touch.min, maxWidth: 120, paddingHorizontal: spacing.sm },
    groupName: { ...type.bodyStrong, fontSize: type.size.sm, color: c.text, flexShrink: 1 },
    scroll: { flex: 1 },
    chips: { alignItems: 'center', gap: spacing.xs, paddingHorizontal: spacing.xs },
    chipTarget: { minWidth: touch.min, minHeight: touch.min, alignItems: 'center', justifyContent: 'center' },
    chip: { paddingHorizontal: spacing.sm, paddingVertical: spacing.xs, borderRadius: radius.sm, borderWidth: 1, borderColor: c.border },
    chipActive: { borderColor: c.accent },
    chipText: { ...type.mono, fontSize: type.size.sm, color: c.textMuted },
  });
