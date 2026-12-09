import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions, type LayoutChangeEvent } from 'react-native';
import Animated, { FadeInDown, useAnimatedStyle, useSharedValue, withSpring, withTiming } from 'react-native-reanimated';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import { scheduleOnRN } from 'react-native-worklets';
import { useTheme } from '../../context/ThemeContext';
import { ThemeColors, motion, radius, spacing, touch, type } from '../../constants/theme';
import { messageBarCopy as copy } from '../../constants/copy';
import { useReduceMotion } from '../motion/useReduceMotion';
import { PixelIcon } from '../PixelIcon';
import { BarTrain } from '../brand/BarTrain';
import { Button } from '../ui';
import { summaryLine, type MessageItem, type MessageTone } from './messageBarModel';

/**
 * The one spring the app allows, approved for the message bar: it settles in about 450 ms with a small overshoot.
 * DESIGN.md's no-spring rule holds everywhere else.
 */
const SPRING = { damping: 18, stiffness: 220 } as const; // design-exception: the message bar's approved spring
/** Items drop in one after another, this far apart. */
const STAGGER_MS = 40;
/** Space above and below the card, and its hairline: the animated height is the content's plus these. */
const PAD_TOP = spacing.sm;
const PAD_BOTTOM = spacing.xs;
const BORDER = 1;
/** The chevron's size, and the rail's thickness along the bar's bottom edge. */
const CHEVRON = 20;
const RAIL = 2;
/** The opened items scroll inside this share of the screen's height, so the transfers below never get pushed off. */
const OPEN_MAX_SHARE = 0.4;
/** Past this share of the bar's width a swipe hides it; short of it the bar springs back. */
const DISMISS_SHARE = 1 / 3;

export interface Arrival {
  /** A new id plays the train again. */
  id: number;
  label: string;
}

export interface MessageBarProps {
  /** Shown while something holds and the bar wasn't swiped away from all of it, or while the train plays. */
  shown: boolean;
  items: readonly MessageItem[];
  /** 0 to 1 while links are being added (the rail), null otherwise. */
  rail: number | null;
  arrival: Arrival | null;
  /** The swipe went past a third: the screen hides the bar and offers Undo. */
  onDismiss: () => void;
}

/**
 * One line above the Transfers list for the things that are not one download. Tap to open it in place, tap again to
 * fold it, swipe it sideways to hide it. Its height animates and the card fills it, so the list below moves with the
 * card's edge, with no gap, instead of jumping.
 */
export function MessageBar({ shown, items, rail, arrival, onDismiss }: MessageBarProps) {
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const reduce = useReduceMotion();
  const { height: windowH } = useWindowDimensions();
  const [open, setOpen] = useState(false);
  const [width, setWidth] = useState(0);
  const [contentH, setContentH] = useState(0);

  // What the bar last showed, kept while it folds away, so it never empties before its height reaches 0.
  const last = useRef({ items, arrival, rail });
  if (shown) last.current = { items, arrival, rail };
  const view = last.current;
  const arriving = !!view.arrival;

  const height = useSharedValue(0);
  const tx = useSharedValue(0);
  const turn = useSharedValue(0);
  const railW = useSharedValue(0);
  const widthSV = useSharedValue(0);

  useEffect(() => {
    const target = shown ? contentH + PAD_TOP + PAD_BOTTOM + BORDER * 2 : 0;
    if (reduce) height.value = target;
    else if (shown) height.value = withSpring(target, SPRING);
    else height.value = withTiming(0, { duration: motion.duration.base });
  }, [shown, contentH, reduce, height]);

  // Undo brings the bar back where it was, not off the side it flew to.
  useEffect(() => {
    if (shown) tx.value = 0;
    else setOpen(false);
  }, [shown, tx]);

  // A swipe that hid nothing for good (something new came at the same moment) leaves the bar shown: the card springs
  // back instead of staying off the side with its height still taken.
  const [flung, setFlung] = useState(0);
  const dismissNow = useCallback(() => {
    onDismiss();
    setFlung((n) => n + 1);
  }, [onDismiss]);
  useEffect(() => {
    if (flung && shown) tx.value = reduce ? 0 : withSpring(0, SPRING);
    // Only a finished swipe asks; a change of shown is handled above.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [flung]);

  useEffect(() => {
    turn.value = reduce ? (open ? 1 : 0) : withSpring(open ? 1 : 0, SPRING);
  }, [open, reduce, turn]);

  const fill = arriving ? 1 : view.rail;
  useEffect(() => {
    const target = (fill ?? 0) * width;
    railW.value = reduce ? target : withTiming(target, { duration: motion.duration.base });
  }, [fill, width, reduce, railW]);

  const onLayout = useCallback((e: LayoutChangeEvent) => setContentH(e.nativeEvent.layout.height), []);
  const onCardLayout = useCallback(
    (e: LayoutChangeEvent) => {
      setWidth(e.nativeEvent.layout.width);
      widthSV.value = e.nativeEvent.layout.width;
    },
    [widthSV],
  );

  // While the train plays the bar can't be swiped: it holds only the arrival, so a swipe would hide nothing and leave
  // the card off the side until the train ends.
  const pan = useMemo(
    () =>
      Gesture.Pan()
        .enabled(!arriving)
        .activeOffsetX([-12, 12])
        .failOffsetY([-8, 8])
        .onUpdate((e) => {
          tx.value = e.translationX;
        })
        .onEnd(() => {
          const w = widthSV.value;
          if (w > 0 && Math.abs(tx.value) > w * DISMISS_SHARE) {
            const away = Math.sign(tx.value) * w * 1.3;
            if (reduce) {
              tx.value = away;
              scheduleOnRN(dismissNow);
            } else {
              tx.value = withTiming(away, { duration: motion.duration.base }, (done) => {
                if (done) scheduleOnRN(dismissNow);
              });
            }
          } else {
            tx.value = reduce ? 0 : withSpring(0, SPRING);
          }
        }),
    [reduce, dismissNow, tx, widthSV, arriving],
  );

  const wrapStyle = useAnimatedStyle(() => ({ height: height.value }));
  const cardStyle = useAnimatedStyle(() => {
    const w = widthSV.value || 1;
    return {
      opacity: 1 - Math.min(Math.abs(tx.value) / w, 1) * 0.7,
      transform: [{ translateX: tx.value }, { rotate: `${tx.value / 60}deg` }],
    };
  });
  const chevronStyle = useAnimatedStyle(() => ({ transform: [{ rotate: `${turn.value * 180}deg` }] }));
  const railStyle = useAnimatedStyle(() => ({ width: railW.value }));

  const toneColor = (t: MessageTone) => (t === 'danger' ? colors.danger : t === 'warning' ? colors.warning : t === 'download' ? colors.download : colors.text);
  const first = view.items[0];
  const line = arriving ? (view.arrival as Arrival).label : summaryLine(view.items);
  const lineColor = arriving ? colors.accentText : first ? toneColor(first.tone) : colors.text;
  const count = view.items.length;

  return (
    // Folded away, its last items stay drawn at height 0 until they fade: a screen reader must not find them there.
    <Animated.View
      style={[styles.wrap, wrapStyle]}
      testID="message-bar"
      importantForAccessibility={shown ? 'auto' : 'no-hide-descendants'}
      accessibilityElementsHidden={!shown}
    >
      <View style={styles.pad}>
        <GestureDetector gesture={pan}>
          <Animated.View style={[styles.card, cardStyle]} onLayout={onCardLayout}>
            {/* The train rides in the head's padding, on the rail, and stops short of the chevron and the gap before it. */}
            {arriving ? <BarTrain key={(view.arrival as Arrival).id} left={spacing.md} right={spacing.md + CHEVRON + spacing.sm} bottom={RAIL} /> : null}
            <View onLayout={onLayout}>
              <Pressable
                onPress={() => setOpen((o) => !o)}
                disabled={count === 0}
                style={styles.head}
                accessibilityRole="button"
                accessibilityLabel={arriving ? line : copy.label(count, line)}
                accessibilityHint={open ? copy.foldHint : copy.openHint}
                accessibilityState={{ expanded: open }}
                accessibilityActions={arriving ? [] : [{ name: 'dismiss', label: copy.hide }]}
                onAccessibilityAction={(e) => {
                  if (e.nativeEvent.actionName === 'dismiss' && !arriving) onDismiss();
                }}
              >
                <PixelIcon name={arriving ? 'check' : first?.icon ?? 'bell'} size={20} color={arriving ? colors.accentText : lineColor} />
                <Text style={[styles.line, { color: lineColor }]} numberOfLines={1}>
                  {line}
                </Text>
                {count > 0 ? (
                  <Animated.View style={chevronStyle}>
                    <PixelIcon name="chevron-down" size={CHEVRON} color={colors.textMuted} />
                  </Animated.View>
                ) : null}
              </Pressable>
              {open ? (
                <ScrollView style={{ maxHeight: Math.round(windowH * OPEN_MAX_SHARE) }} nestedScrollEnabled>
                  {view.items.map((item, i) => (
                    <Animated.View
                      key={item.key}
                      style={styles.item}
                      entering={reduce ? undefined : FadeInDown.delay(i * STAGGER_MS).springify().damping(SPRING.damping).stiffness(SPRING.stiffness)}
                    >
                      <Text style={[styles.title, { color: toneColor(item.tone) }]}>{item.title}</Text>
                      {item.body ? <Text style={styles.body}>{item.body}</Text> : null}
                      {item.actions.length ? (
                        <View style={styles.actions}>
                          {item.actions.map((a, at) => (
                            <Button key={a.label} label={a.label} variant={at === 0 ? 'secondary' : 'ghost'} disabled={a.disabled} onPress={a.onPress} />
                          ))}
                        </View>
                      ) : null}
                    </Animated.View>
                  ))}
                </ScrollView>
              ) : null}
            </View>
            {fill !== null ? (
              <View style={styles.track} pointerEvents="none">
                <Animated.View style={[styles.fill, { backgroundColor: arriving ? colors.accent : colors.download }, railStyle]} />
              </View>
            ) : null}
          </Animated.View>
        </GestureDetector>
      </View>
    </Animated.View>
  );
}

const makeStyles = (c: ThemeColors) =>
  StyleSheet.create({
    wrap: { overflow: 'hidden' },
    pad: { flex: 1, paddingHorizontal: spacing.lg, paddingTop: PAD_TOP, paddingBottom: PAD_BOTTOM },
    // The card fills the animated height, so while it springs the card itself grows and settles: no blank strip shows
    // between it and the list.
    card: {
      flex: 1,
      backgroundColor: c.surface,
      borderWidth: BORDER,
      borderColor: c.border,
      borderRadius: radius.lg,
      overflow: 'hidden',
    },
    head: {
      minHeight: touch.min,
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
      paddingHorizontal: spacing.md,
    },
    line: { ...type.body, fontSize: type.size.md, flex: 1 },
    item: { paddingHorizontal: spacing.md, paddingVertical: spacing.sm, borderTopWidth: 1, borderTopColor: c.border },
    title: { ...type.bodyStrong, fontSize: type.size.md },
    body: { ...type.body, fontSize: type.size.sm, color: c.textMuted, marginTop: 2 },
    actions: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, marginTop: spacing.xs },
    track: { position: 'absolute', left: 0, right: 0, bottom: 0, height: RAIL, backgroundColor: c.surfaceRaised }, // design-exception: the rail is a 2 dp line
    fill: { height: RAIL }, // design-exception: the rail is a 2 dp line
  });
