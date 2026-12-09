import React, { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AccessibilityInfo, ScrollView, StyleSheet, Text, View } from 'react-native';
import Animated, { useAnimatedStyle, useSharedValue, withTiming, type SharedValue } from 'react-native-reanimated';
import { GestureDetector, usePanGesture } from 'react-native-gesture-handler';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme } from '../../context/ThemeContext';
import { ThemeColors, motion, radius, spacing, touch, type } from '../../constants/theme';
import { browserTabs } from '../../constants/copy';
import { haptic } from '../../constants/haptics';
import { hostOf } from '../../utils/browserUrl';
import { isBlank, type Tab, type TabGroup } from '../../utils/browser/tabs';
import { useReduceMotion } from '../motion';
import { PixelIcon } from '../PixelIcon';
import { IconButton, ListRow, PressableScale, Sheet } from '../ui';
import { GroupDot, colourName, groupTitle } from './groupParts';
import { titleOf } from './TabSwitcher';

const G = browserTabs.groups;
/** A row is 56 dp with an 8 dp gap below, so a slot is a plain multiple of this. */
const ROW_STEP = 64;
const ROW_HEIGHT = 56;
const LONG_PRESS_MS = 300;
/** A lift that moves less than this is a long-press: it opens the tab's menu instead of moving the tab. */
const STILL_DP = 8;

export interface GroupPageProps {
  group: TabGroup;
  /** The group's tabs, in group order. */
  tabs: Tab[];
  activeId: string;
  onBack: () => void;
  onSelect: (id: string) => void;
  onCloseTab: (id: string) => void;
  onNewTab: () => void;
  onRename: () => void;
  onChangeColour: () => void;
  onUngroup: () => void;
  onDelete: () => void;
  /** Long-press a row (or lift it without moving): the tab's menu. */
  onTabMenu: (id: string) => void;
  onMove: (id: string, to: number) => void;
  onRemove: (id: string) => void;
  /** The colour dot and the title: the sheet hands focus back to them. */
  dotRef?: React.RefObject<any>;
  titleRef?: React.RefObject<any>;
}

interface DragState {
  /** Index of the lifted row, or -1. */
  active: SharedValue<number>;
  /** Slot the lifted row would drop into. */
  target: SharedValue<number>;
  dragY: SharedValue<number>;
}

interface RowProps {
  tab: Tab;
  index: number;
  count: number;
  active: boolean;
  drag: DragState;
  removeTop: React.RefObject<number>;
  onLift: (lifted: boolean) => void;
  onOverRemove: (over: boolean) => void;
  onSelect: (id: string) => void;
  onCloseTab: (id: string) => void;
  onTabMenu: (id: string) => void;
  onMove: (id: string, to: number) => void;
  onRemove: (id: string) => void;
}

function GroupTabRow({ tab, index, count, active, drag, removeTop, onLift, onOverRemove, onSelect, onCloseTab, onTabMenu, onMove, onRemove }: RowProps) {
  const { colors } = useTheme();
  const s = useMemo(() => makeStyles(colors), [colors]);
  const reduceMotion = useReduceMotion();
  // The pan callbacks run on the JS thread (runOnJS), so they read the latest props through a ref.
  const live = useRef({ index, count, tab, onMove, onRemove, onTabMenu, onLift, onOverRemove });
  live.current = { index, count, tab, onMove, onRemove, onTabMenu, onLift, onOverRemove };
  const lifted = useRef(false);
  const moved = useRef(0);
  const over = useRef(false);

  const pan = usePanGesture({
    activateAfterLongPress: LONG_PRESS_MS,
    runOnJS: true,
    onActivate: () => {
      lifted.current = true;
      moved.current = 0;
      over.current = false;
      drag.dragY.value = 0;
      drag.target.value = live.current.index;
      drag.active.value = live.current.index;
      live.current.onLift(true);
      haptic('tap');
    },
    onUpdate: (e) => {
      if (!lifted.current) return;
      const { index: at, count: n } = live.current;
      moved.current = Math.max(moved.current, Math.abs(e.translationY), Math.abs(e.translationX));
      const isOver = removeTop.current > 0 && e.absoluteY >= removeTop.current;
      if (isOver !== over.current) {
        over.current = isOver;
        live.current.onOverRemove(isOver);
        haptic('select');
      }
      // Past the last row the lifted row keeps following the finger down to the "Remove from group" target.
      const y = Math.max(-at * ROW_STEP, isOver ? e.translationY : Math.min((n - 1 - at) * ROW_STEP + ROW_STEP, e.translationY));
      drag.dragY.value = y;
      const slot = Math.max(0, Math.min(n - 1, Math.round(at + y / ROW_STEP)));
      if (!isOver && slot !== drag.target.value) {
        drag.target.value = slot;
        haptic('select');
      }
    },
    onFinalize: (e) => {
      if (!lifted.current) return;
      lifted.current = false;
      const { index: at, tab: t, onMove: move, onRemove: remove, onTabMenu: menu, onLift: lift, onOverRemove: overRemove } = live.current;
      const slot = drag.target.value;
      const wasOver = over.current;
      over.current = false;
      lift(false);
      overRemove(false);
      const reset = () => {
        drag.active.value = -1;
        drag.dragY.value = 0;
        drag.target.value = -1;
      };
      if (e.canceled) {
        // The system took the gesture away (a call, a back swipe): nothing was dropped, so put the row back.
        reset();
      } else if (moved.current < STILL_DP) {
        reset();
        menu(t.id);
      } else if (wasOver) {
        reset();
        remove(t.id);
      } else if (slot !== at) {
        // The shared values reset once the new order has rendered (see GroupPage), so the row never jumps.
        move(t.id, slot);
      } else reset();
    },
  });

  const rowStyle = useAnimatedStyle(() => {
    const a = drag.active.value;
    const t = drag.target.value;
    if (a === index) {
      return { transform: [{ translateY: drag.dragY.value }], zIndex: 10, backgroundColor: colors.surfaceRaised, borderColor: colors.accent };
    }
    let shift = 0;
    if (a >= 0) {
      if (a < t && index > a && index <= t) shift = -ROW_STEP;
      else if (a > t && index >= t && index < a) shift = ROW_STEP;
    }
    return {
      transform: [{ translateY: reduceMotion ? shift : withTiming(shift, { duration: motion.duration.fast }) }],
      zIndex: 0,
      backgroundColor: colors.surface,
      borderColor: active ? colors.accent : colors.border,
    };
  });

  const title = titleOf(tab);
  const host = isBlank(tab) ? '' : hostOf(tab.url);
  return (
    <GestureDetector gesture={pan}>
      <Animated.View style={[s.row, rowStyle]}>
        <PressableScale
          onPress={() => {
            haptic('select');
            onSelect(tab.id);
          }}
          // A hold is the drag's (it lifts the row, or opens the menu when the finger stays still), so a hold must never
          // also count as a tap: the press turns into a do-nothing long press just before the lift.
          onLongPress={() => {}}
          delayLongPress={LONG_PRESS_MS - 50}
          accessibilityRole="button"
          accessibilityLabel={host && host !== title ? `${title}, ${host}` : title}
          accessibilityState={{ selected: active }}
          accessibilityActions={[
            ...(index > 0 ? [{ name: 'moveUp', label: G.moveUp }] : []),
            ...(index < count - 1 ? [{ name: 'moveDown', label: G.moveDown }] : []),
            { name: 'remove', label: G.removeFromGroup },
            { name: 'longpress', label: G.addToGroup },
          ]}
          onAccessibilityAction={(e) => {
            const name = e.nativeEvent.actionName;
            if (name === 'moveUp' || name === 'moveDown') {
              const to = name === 'moveUp' ? index - 1 : index + 1;
              onMove(tab.id, to);
              AccessibilityInfo.announceForAccessibility(`${title}, ${to + 1} of ${count}`);
            } else if (name === 'remove') onRemove(tab.id);
            else if (name === 'longpress') onTabMenu(tab.id);
          }}
          style={s.rowMain}
        >
          <Text style={s.title} numberOfLines={1}>
            {title}
          </Text>
          {host ? (
            <Text style={s.host} numberOfLines={1}>
              {host}
            </Text>
          ) : null}
        </PressableScale>
        <IconButton
          icon="close"
          accessibilityLabel={browserTabs.switcher.closeTabLabel(title)}
          onPress={() => {
            haptic('tap');
            onCloseTab(tab.id);
          }}
        />
      </Animated.View>
    </GestureDetector>
  );
}

/** One group, full screen: its tabs in group order, "+" for a new tab in it, and a menu. Hold a row and drag to reorder. */
export function GroupPage(props: GroupPageProps) {
  const { group, tabs, activeId, onBack, onNewTab, onRename, onChangeColour, onUngroup, onDelete, dotRef, titleRef } = props;
  const { colors } = useTheme();
  const s = useMemo(() => makeStyles(colors), [colors]);
  const insets = useSafeAreaInsets();
  const [menuOpen, setMenuOpen] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [overRemove, setOverRemove] = useState(false);
  const removeRef = useRef<React.ComponentRef<typeof View>>(null);
  /** The top of the "Remove from group" target on screen, measured when it appears; 0 while there is none. */
  const removeTop = useRef(0);

  const active = useSharedValue(-1);
  const target = useSharedValue(-1);
  const dragY = useSharedValue(0);
  const drag = useMemo<DragState>(() => ({ active, target, dragY }), [active, target, dragY]);
  const orderKey = tabs.map((t) => t.id).join(',');
  // Reset before paint once the new order has rendered, so the dropped row lands without a jump.
  useLayoutEffect(() => {
    active.value = -1;
    target.value = -1;
    dragY.value = 0;
  }, [orderKey, active, target, dragY]);

  const onLift = useCallback((lifted: boolean) => {
    setDragging(lifted);
    if (!lifted) removeTop.current = 0;
  }, []);

  const title = groupTitle(group, tabs.length);
  const colour = colourName(group);
  const menuRow = (fn: () => void) => () => {
    setMenuOpen(false);
    haptic('select');
    fn();
  };
  return (
    <View style={[s.root, { paddingTop: insets.top, paddingBottom: insets.bottom }]}>
      <View style={s.header}>
        <IconButton icon="back" accessibilityLabel="Back" onPress={onBack} />
        <PressableScale pressableRef={dotRef} onPress={onChangeColour} accessibilityRole="button" accessibilityLabel={G.colourDotLabel(colour)} style={s.dotButton}>
          <GroupDot group={group} />
        </PressableScale>
        <PressableScale pressableRef={titleRef} onPress={onRename} accessibilityRole="button" accessibilityLabel={G.titleLabel(title)} style={s.titleButton}>
          <Text style={s.heading} numberOfLines={1} accessibilityRole="header">
            {title}
          </Text>
        </PressableScale>
        <IconButton icon="plus" accessibilityLabel={G.newTabInLabel(group.name)} onPress={onNewTab} />
        <IconButton icon="more" accessibilityLabel={G.menuLabel} onPress={() => setMenuOpen(true)} />
      </View>
      <ScrollView contentContainerStyle={s.list} scrollEnabled={!dragging}>
        {tabs.map((t, i) => (
          <GroupTabRow
            key={t.id}
            tab={t}
            index={i}
            count={tabs.length}
            active={t.id === activeId}
            drag={drag}
            removeTop={removeTop}
            onLift={onLift}
            onOverRemove={setOverRemove}
            onSelect={props.onSelect}
            onCloseTab={props.onCloseTab}
            onTabMenu={props.onTabMenu}
            onMove={props.onMove}
            onRemove={props.onRemove}
          />
        ))}
      </ScrollView>
      {/* Shown only during a drag. Measured once it is laid out, so a drop below its top edge removes the tab. */}
      {dragging ? (
        <View
          ref={removeRef}
          onLayout={() => removeRef.current?.measureInWindow((_x: number, y: number) => (removeTop.current = y))}
          style={[s.remove, overRemove && s.removeOver]}
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
        >
          <PixelIcon name="minus" size={20} color={overRemove ? colors.text : colors.textMuted} />
          <Text style={[s.removeText, overRemove && { color: colors.text }]}>{G.removeFromGroup}</Text>
        </View>
      ) : null}
      <Sheet visible={menuOpen} onClose={() => setMenuOpen(false)} title={G.menuLabel}>
        <ListRow icon="pencil" title={G.rename} onPress={menuRow(onRename)} />
        <ListRow icon="interface" title={G.changeColour} onPress={menuRow(onChangeColour)} />
        <ListRow icon="grid" title={G.ungroup} onPress={menuRow(onUngroup)} />
        <ListRow icon="trash" title={G.deleteGroup} destructive onPress={menuRow(onDelete)} />
      </Sheet>
    </View>
  );
}

const makeStyles = (c: ThemeColors) =>
  StyleSheet.create({
    root: { ...StyleSheet.absoluteFill, backgroundColor: c.bg, zIndex: 11 },
    header: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs, paddingHorizontal: spacing.xs, minHeight: 56 },
    dotButton: { width: touch.min, height: touch.min, alignItems: 'center', justifyContent: 'center' },
    titleButton: { flex: 1, minHeight: touch.min, justifyContent: 'center' },
    heading: { ...type.heading, fontSize: type.size.lg, color: c.text },
    list: { padding: spacing.md },
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      height: ROW_HEIGHT,
      marginBottom: ROW_STEP - ROW_HEIGHT,
      paddingLeft: spacing.md,
      paddingRight: spacing.xs,
      backgroundColor: c.surface,
      borderWidth: 1,
      borderColor: c.border,
      borderRadius: radius.md,
    },
    rowMain: { flex: 1, minHeight: ROW_HEIGHT, justifyContent: 'center', paddingVertical: spacing.sm },
    title: { ...type.mono, fontSize: type.size.md, color: c.text },
    host: { ...type.body, fontSize: type.size.sm, color: c.textMuted, marginTop: 2 },
    remove: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: spacing.sm,
      minHeight: 64,
      margin: spacing.md,
      borderWidth: 1,
      borderStyle: 'dashed',
      borderColor: c.borderStrong,
      borderRadius: radius.md,
    },
    removeOver: { borderColor: c.danger, borderStyle: 'solid' },
    removeText: { ...type.bodyStrong, fontSize: type.size.base, color: c.textMuted },
  });
