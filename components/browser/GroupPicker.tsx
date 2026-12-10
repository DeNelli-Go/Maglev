import React, { useMemo } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useTheme } from '../../context/ThemeContext';
import { ThemeColors, radius, spacing, touch, type } from '../../constants/theme';
import { browserTabs } from '../../constants/copy';
import { haptic } from '../../constants/haptics';
import type { TabGroup } from '../../utils/browser/tabs';
import { ListRow, PressableScale, Sheet } from '../ui';
import { GroupDot, colourName } from './groupParts';

const G = browserTabs.groups;

export interface GroupPickerProps {
  visible: boolean;
  /** The tab's title, under the sheet title. */
  tabTitle: string;
  /** Only groups of the tab's own kind (`pickerGroups`), each with its tab count. */
  groups: { group: TabGroup; count: number }[];
  /** The tab's group now: shown selected, and does nothing. */
  currentId: string | null;
  onPick: (groupId: string) => void;
  onNewGroup: () => void;
  onClose: () => void;
}

/** "Add tab to group": "New group" first, then the groups. An unnamed group reads "Unnamed group" here. */
export function GroupPicker({ visible, tabTitle, groups, currentId, onPick, onNewGroup, onClose }: GroupPickerProps) {
  const { colors } = useTheme();
  const s = useMemo(() => makeStyles(colors), [colors]);
  return (
    <Sheet visible={visible} onClose={onClose} title={G.addToGroup} subtitle={tabTitle} testID="group-picker">
      <ListRow icon="plus" title={G.newGroupRow} onPress={onNewGroup} />
      {groups.map(({ group, count }) => {
        const current = group.id === currentId;
        const name = group.name || G.unnamed;
        return (
          <PressableScale
            key={group.id}
            onPress={() => {
              if (current) return;
              haptic('select');
              onPick(group.id);
            }}
            accessibilityRole="button"
            accessibilityLabel={`${name}, ${G.count(count)}, ${colourName(group).toLowerCase()}`}
            accessibilityState={{ selected: current }}
            style={[s.row, current && s.rowCurrent]}
          >
            <View style={s.dotBox}>
              <GroupDot group={group} />
            </View>
            <View style={s.text}>
              <Text style={s.name} numberOfLines={1}>
                {name}
              </Text>
              <Text style={s.count}>{G.count(count)}</Text>
            </View>
          </PressableScale>
        );
      })}
    </Sheet>
  );
}

const makeStyles = (c: ThemeColors) =>
  StyleSheet.create({
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      minHeight: 56,
      borderRadius: radius.md,
      borderWidth: 1,
      borderColor: 'transparent',
      paddingRight: spacing.md,
    },
    rowCurrent: { borderColor: c.accent },
    dotBox: { width: touch.min, height: touch.min, alignItems: 'center', justifyContent: 'center' },
    text: { flex: 1, paddingVertical: spacing.sm },
    name: { ...type.bodyStrong, fontSize: type.size.base, color: c.text },
    count: { ...type.body, fontSize: type.size.sm, color: c.textMuted, marginTop: 2 },
  });
