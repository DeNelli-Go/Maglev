import React, { useEffect, useMemo, useRef } from 'react';
import { Animated, StyleSheet, Text } from 'react-native';
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg';
import { useTheme } from '../../context/ThemeContext';
import { ThemeColors, motion, radius, spacing, touch, type } from '../../constants/theme';
import { PixelIcon } from '../PixelIcon';
import { PressableScale } from '../ui';
import { useReduceMotion } from '../motion';

const MORE_BELOW_LABEL = 'More below';
const FADE_HEIGHT = 72;
// Eased stops (0 = clear top, 1 = solid bottom) so the fade starts gently instead of showing a hard edge.
const FADE_STOPS = [0, 0.08, 0.2, 0.36, 0.55, 0.75, 0.9, 1];
const BOB_CYCLES = 3;

/**
 * A soft fade into the background over the bottom edge of a scroll view. One SVG gradient, so there are no seams: the old
 * stack of 6 dp bands landed on fractional pixels on most screen densities, and the anti-aliased edges let a faint line of
 * content show through just above the tab bar. The last stop is fully opaque and the gradient runs to the very last pixel.
 */
export function BottomFade({ hidden }: { hidden: boolean }) {
  const { colors } = useTheme();
  const opacity = useRef(new Animated.Value(hidden ? 0 : 1)).current;
  useEffect(() => {
    Animated.timing(opacity, { toValue: hidden ? 0 : 1, duration: motion.duration.fast, useNativeDriver: true }).start();
  }, [hidden, opacity]);
  return (
    <Animated.View pointerEvents="none" style={[fadeStyle.root, { opacity }]}>
      <Svg width="100%" height="100%" preserveAspectRatio="none">
        <Defs>
          <LinearGradient id="moreBelowFade" x1="0" y1="0" x2="0" y2="1">
            {FADE_STOPS.map((o, i) => (
              <Stop key={i} offset={i / (FADE_STOPS.length - 1)} stopColor={colors.bg} stopOpacity={o} />
            ))}
          </LinearGradient>
        </Defs>
        <Rect x="0" y="0" width="100%" height="100%" fill="url(#moreBelowFade)" />
      </Svg>
    </Animated.View>
  );
}

/** First-visit pill: bobs three times, then rests. Tapping it is the caller's job (scroll down, mark seen). */
export function MoreBelowPill({ onPress }: { onPress: () => void }) {
  const { colors } = useTheme();
  const s = useMemo(() => makeStyles(colors), [colors]);
  const reduceMotion = useReduceMotion();
  const bob = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (reduceMotion) return;
    const run = Animated.loop(
      Animated.sequence([
        Animated.timing(bob, { toValue: 4, duration: motion.loop.bob, useNativeDriver: true }),
        Animated.timing(bob, { toValue: 0, duration: motion.loop.bob, useNativeDriver: true }),
      ]),
      { iterations: BOB_CYCLES },
    );
    run.start();
    return () => run.stop();
  }, [reduceMotion, bob]);
  return (
    <Animated.View style={[s.wrap, { transform: [{ translateY: bob }] }]} pointerEvents="box-none">
      <PressableScale
        onPress={onPress}
        accessibilityRole="button"
        accessibilityLabel="Scroll down for more settings"
        style={s.pill}
      >
        <Text style={s.text}>{MORE_BELOW_LABEL}</Text>
        <PixelIcon name="chevron-down" size={16} color={colors.textMuted} />
      </PressableScale>
    </Animated.View>
  );
}

const fadeStyle = StyleSheet.create({
  root: { position: 'absolute', left: 0, right: 0, bottom: 0, height: FADE_HEIGHT },
});

const makeStyles = (c: ThemeColors) =>
  StyleSheet.create({
    wrap: { position: 'absolute', left: 0, right: 0, bottom: spacing.md, alignItems: 'center' },
    pill: {
      minHeight: touch.min,
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.xs,
      paddingHorizontal: spacing.md,
      borderRadius: radius.pill,
      backgroundColor: c.surfaceRaised,
      borderWidth: 1,
      borderColor: c.border,
    },
    text: { ...type.bodyStrong, fontSize: type.size.md, color: c.text },
  });
