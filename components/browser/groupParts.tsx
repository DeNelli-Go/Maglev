import React from 'react';
import { View } from 'react-native';
import { useTheme } from '../../context/ThemeContext';
import { browserTabs } from '../../constants/copy';
import type { TabGroup } from '../../utils/browser/tabs';

const G = browserTabs.groups;

/** A group's colour as a dot: the only place the colour shows, always beside the name or the count. */
export function GroupDot({ group, size = 12 }: { group: Pick<TabGroup, 'color'>; size?: number }) {
  const { colors } = useTheme();
  return <View pointerEvents="none" style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: colors.groups[group.color] }} />;
}

/** The name a group shows: its own, or its tab count when unnamed ("3 tabs"). */
export const groupTitle = (group: Pick<TabGroup, 'name'>, count: number): string => group.name || G.count(count);

/** The colour's name on screen ("Blue"). */
export const colourName = (group: Pick<TabGroup, 'color'>): string => G.colours[group.color];
