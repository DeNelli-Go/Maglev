import React, { useEffect } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated, { Easing, interpolate, useAnimatedStyle, useSharedValue, withDelay, withTiming, type SharedValue } from 'react-native-reanimated';
import Svg, { Path } from 'react-native-svg';
import { useTheme } from '../../context/ThemeContext';
import { useReduceMotion } from '../motion/useReduceMotion';
import { MARK_BODY, MARK_CYAN, MARK_LIME, MARK_LINES, MARK_RAILS, MARK_RATIO, MARK_VIEWBOX } from './markPaths';

/** The train is this tall on the message bar's rail; its width follows the mark. */
const TRAIN_H = 14;
const TRAIN_W = Math.round(TRAIN_H * MARK_RATIO);
/** Glide in, dock, bounce back a little and settle. */
export const TRAIN_MS = 1500;
/** The sparks drop when the train docks and fade as they rise. */
const SPARK_MS = 700;
/** Where the clock is when the train first touches the dock. */
const DOCK_AT = 0.55;
/** dp the train springs back from the dock before settling. */
const BOUNCE = 4;

/** Four lime sparks around the dock: where each ends up, in dp from where it starts. */
const SPARKS = [
  { at: 12, dx: -8, dy: -10 },
  { at: 18, dx: 2, dy: -14 },
  { at: 24, dx: 10, dy: -8 },
  { at: 30, dx: -3, dy: -12 },
];

/**
 * The brand's maglev train, small, gliding along the message bar's rail when a batch has gone in: it docks at the
 * right end with a small bounce and drops a few lime sparks. [width] is the bar's width. With Remove animations on it
 * stands still at the dock with no sparks, so the arrival is still seen without any motion.
 */
export function BarTrain({ width }: { width: number }) {
  const reduce = useReduceMotion();
  const { colors } = useTheme();
  const clock = useSharedValue(0);
  const sparks = useSharedValue(0);
  const dock = Math.max(0, width - TRAIN_W - 8);

  useEffect(() => {
    if (reduce) {
      clock.value = 1;
      sparks.value = 0;
      return;
    }
    // The owner-approved arrival is one 1.5 s glide with a bounce, longer than motion.duration.max on purpose.
    clock.value = withTiming(1, { duration: TRAIN_MS, easing: Easing.bezier(0.5, 0, 0.3, 1) }); // design-exception: the train's one glide
    sparks.value = withDelay(TRAIN_MS * DOCK_AT, withTiming(1, { duration: SPARK_MS, easing: Easing.out(Easing.cubic) })); // design-exception: sparks fade over 700 ms
  }, [reduce, clock, sparks]);

  const trainStyle = useAnimatedStyle(() => ({
    transform: [
      {
        translateX: interpolate(clock.value, [0, DOCK_AT, 0.62, 0.7, 1], [-TRAIN_W, dock, dock - BOUNCE, dock, dock]),
      },
    ],
  }));

  if (width <= 0) return null;
  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="none" importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
      <Animated.View style={[styles.train, trainStyle]}>
        <Svg width={TRAIN_W} height={TRAIN_H} viewBox={MARK_VIEWBOX}>
          <Path d={MARK_LINES} fill={MARK_CYAN} />
          <Path d={MARK_BODY} fill={MARK_LIME} />
          <Path d={MARK_RAILS} fill={MARK_CYAN} />
        </Svg>
      </Animated.View>
      {SPARKS.map((s) => (
        <Spark key={s.at} progress={sparks} left={dock + TRAIN_W - s.at} dx={s.dx} dy={s.dy} color={colors.accent} />
      ))}
    </View>
  );
}

function Spark({ progress, left, dx, dy, color }: { progress: SharedValue<number>; left: number; dx: number; dy: number; color: string }) {
  const style = useAnimatedStyle(() => ({
    opacity: interpolate(progress.value, [0, 0.2, 1], [0, 1, 0]),
    transform: [{ translateX: dx * progress.value }, { translateY: dy * progress.value }],
  }));
  return <Animated.View style={[styles.spark, { left, backgroundColor: color }, style]} />;
}

const styles = StyleSheet.create({
  train: { position: 'absolute', left: 0, bottom: 3 }, // design-exception: rides just above the 2 dp rail
  spark: { position: 'absolute', bottom: 8, width: 3, height: 3 }, // design-exception: one pixel spark, 3 dp square
});
