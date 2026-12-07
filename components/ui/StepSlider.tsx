import React, { useCallback, useMemo, useRef, useState } from 'react';
import { LayoutChangeEvent, StyleSheet, View, type AccessibilityActionEvent } from 'react-native';
import { GestureDetector, useExclusiveGestures, usePanGesture, useTapGesture } from 'react-native-gesture-handler';
import { useTheme } from '../../context/ThemeContext';
import { haptic } from '../../constants/haptics';
import { touch, type ThemeColors } from '../../constants/theme';

export interface StepSliderProps {
  /** How many stops the track has (at least 2). */
  steps: number;
  /** Stop index of the thumb. */
  index: number;
  onChange: (index: number) => void;
  /** Screen reader name. */
  label: string;
  /** Spoken value of a stop. */
  valueText: (index: number) => string;
}

const TRACK_H = 4;
const THUMB = 20;

/** One thumb on a track that snaps to evenly spaced stops. Same look, gestures and screen reader actions as RangeSlider. */
export function StepSlider({ steps, index, onChange, label, valueText }: StepSliderProps) {
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const [width, setWidth] = useState(0);
  const last = Math.max(steps - 1, 1);
  // Room at each end so the thumb at the edge keeps its whole touch target on screen.
  const inset = touch.min / 2;
  const trackW = Math.max(width - inset * 2, 0);
  const at = Math.min(Math.max(index, 0), last);

  // Gesture callbacks run on the JS thread and read the latest values through a ref.
  const live = useRef({ at, last, trackW, inset, onChange });
  live.current.at = at;
  live.current.last = last;
  live.current.trackW = trackW;
  live.current.onChange = onChange;

  const move = useCallback((idx: number) => {
    const l = live.current;
    const next = Math.min(l.last, Math.max(0, idx));
    if (next === l.at) return;
    haptic('select');
    l.at = next;
    l.onChange(next);
  }, []);

  const indexAt = (x: number) => {
    const l = live.current;
    if (l.trackW <= 0) return 0;
    return Math.round(Math.min(Math.max((x - l.inset) / l.trackW, 0), 1) * l.last);
  };

  // A horizontal drag from the first 8 dp moves the thumb; a vertical move of 12 dp fails it so the page scrolls.
  const pan = usePanGesture({
    runOnJS: true,
    activeOffsetX: [-8, 8],
    failOffsetY: [-12, 12],
    onActivate: (e) => move(indexAt(e.x)),
    onUpdate: (e) => move(indexAt(e.x)),
  });
  const tap = useTapGesture({
    runOnJS: true,
    onActivate: (e) => move(indexAt(e.x)),
  });
  const gesture = useExclusiveGestures(pan, tap);

  const onAction = (e: AccessibilityActionEvent) => {
    if (e.nativeEvent.actionName === 'increment') move(live.current.at + 1);
    if (e.nativeEvent.actionName === 'decrement') move(live.current.at - 1);
  };

  const x = (i: number) => inset + (i / last) * trackW;

  return (
    <GestureDetector gesture={gesture}>
      <View style={styles.root} onLayout={(e: LayoutChangeEvent) => setWidth(e.nativeEvent.layout.width)}>
        <View style={[styles.track, { left: inset, width: trackW }]} />
        <View style={[styles.selected, { left: inset, width: Math.max(x(at) - inset, 0) }]} />
        <View
          accessible
          accessibilityRole="adjustable"
          accessibilityLabel={label}
          accessibilityValue={{ text: valueText(at) }}
          accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
          onAccessibilityAction={onAction}
          style={[styles.hit, { left: x(at) - touch.min / 2 }]}
        >
          <View style={styles.thumb} />
        </View>
      </View>
    </GestureDetector>
  );
}

const makeStyles = (c: ThemeColors) =>
  StyleSheet.create({
    root: { height: touch.min, justifyContent: 'center' },
    track: { position: 'absolute', top: (touch.min - TRACK_H) / 2, height: TRACK_H, borderRadius: TRACK_H / 2, backgroundColor: c.border },
    selected: { position: 'absolute', top: (touch.min - TRACK_H) / 2, height: TRACK_H, borderRadius: TRACK_H / 2, backgroundColor: c.accent },
    hit: { position: 'absolute', top: 0, width: touch.min, height: touch.min, alignItems: 'center', justifyContent: 'center' },
    thumb: { width: THUMB, height: THUMB, borderRadius: THUMB / 2, backgroundColor: c.accent, borderWidth: 2, borderColor: c.bg },
  });
