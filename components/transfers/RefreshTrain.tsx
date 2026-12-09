import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { StyleSheet, Text, View, type LayoutChangeEvent, type NativeScrollEvent, type NativeSyntheticEvent, type ScrollViewProps } from 'react-native';
import { GestureDetector, ScrollView as GestureScrollView, usePanGesture, type PanGesture } from 'react-native-gesture-handler';
import Animated, { Easing, cancelAnimation, useAnimatedStyle, useDerivedValue, useSharedValue, withRepeat, withTiming, type SharedValue } from 'react-native-reanimated';
import { scheduleOnRN, scheduleOnUI } from 'react-native-worklets';
import Svg, { Line, Path } from 'react-native-svg';
import { useTheme } from '../../context/ThemeContext';
import { spacing, type } from '../../constants/theme';
import { haptic } from '../../constants/haptics';
import {
  REFRESH_BACK_MS,
  REFRESH_BACK_STEPS,
  REFRESH_COLLAPSE_MS,
  REFRESH_HUM_MS,
  REFRESH_PULL_PX,
  REFRESH_PULL_STEPS,
  REFRESH_SETTLE_MS,
  REFRESH_SPRINT_MS,
  REFRESH_SPRINT_STEPS,
  REFRESH_STRIP_PX,
  REFRESH_TRAIN_MS,
  REFRESH_TRAIN_STEPS,
  REFRESH_WORD_PX,
  refreshArmed,
  refreshPull,
  stepped,
} from '../../constants/touches';
import { refreshCopy } from '../../constants/copy';
import { useReduceMotion } from '../motion';
import { MARK_BODY, MARK_LINES, MARK_RAILS, MARK_RATIO, MARK_VIEWBOX } from '../brand/markPaths';
import { useMarkInk } from '../brand/MaglevMark';

const TRAIN_H = 20;
const TRAIN_W = TRAIN_H * MARK_RATIO;
/** The drawing box above the list. It is taller than the longest pull and slides down with it, so nothing re-lays out. */
const BOX_H = 200;
/** The track and train sit this far in from the edges and up from the bottom of the strip. */
const INSET = spacing.lg;
const TRACK_BOTTOM = 6;
const TRAIN_BOTTOM = 8;
const WORD_BOTTOM = 36;
/** The train's 1 px hum while armed: four positions, one every REFRESH_HUM_MS. */
const HUM_X = [0, 1, 0, 1];
const HUM_Y = [0, 0, -1, -1];
/** The sprint's three afterimages and speed lines: how faint each is, how long, how far up. */
const GHOST_OPACITY = [0.45, 0.25, 0.12];
const LINE_LEN = [70, 46, 30];
const LINE_LEAD = [6, 2, 10];
const LINE_BOTTOM = [22, 15, 11];
const LINE_OPACITY = [0.7, 0.5, 0.35];

/** Where the strip is. One step of the pull, the sprint, the crossing and the roll back each animate `k` from 0 to 1. */
const IDLE = 0;
const PULL = 1;
const SPRINT = 2;
const CROSS = 3;
const HOLD = 4;
const COLLAPSE = 5;
const BACK = 6;

const easeOut = Easing.out(Easing.cubic);

function trainLeft() {
  'worklet';
  return -TRAIN_W - 2;
}
function trainMid(w: number) {
  'worklet';
  return w / 2 - TRAIN_W / 2;
}
function trainExit(w: number) {
  'worklet';
  return w + 8;
}
/** While pulling, the train steps in from the left in REFRESH_PULL_STEPS hard steps and stops mid-line at the threshold. */
function pullX(pull: number, w: number) {
  'worklet';
  return trainLeft() + stepped(pull / REFRESH_PULL_PX, REFRESH_PULL_STEPS) * (trainMid(w) - trainLeft());
}
/** design-exception: the sprint and the roll back speed up (squared steps); a leaving train accelerates, it does not ease out. */
function sprintX(k: number, w: number) {
  'worklet';
  const s = stepped(k, REFRESH_SPRINT_STEPS);
  return trainMid(w) + s * s * (trainExit(w) - trainMid(w));
}

interface Pull {
  pan: PanGesture;
  atTop: SharedValue<boolean>;
}
const PullContext = createContext<Pull | null>(null);

/**
 * The list's scroll view. It reports whether the list is at its top, so a pull can only start there, and it waits
 * for the pull to fail before it scrolls: a drag down at the top is the pull, any other drag scrolls as usual.
 * Pass it as `renderScrollComponent` of the list inside `RefreshTrain`.
 */
function RefreshScroll(props: React.ComponentProps<typeof GestureScrollView>) {
  const pull = useContext(PullContext);
  const { onScroll } = props;
  const atTop = pull?.atTop;
  // A fresh scroll view starts at the top; without this a flag left false by an earlier one would block the pull.
  useEffect(() => {
    if (atTop) atTop.value = true;
  }, [atTop]);
  const { onLayout, onContentSizeChange } = props;
  const handleLayout = useCallback(
    (e: LayoutChangeEvent) => {
      if (atTop) atTop.value = true;
      onLayout?.(e);
    },
    [atTop, onLayout],
  );
  const handleContentSize = useCallback(
    (w: number, h: number) => {
      if (atTop) atTop.value = true;
      onContentSizeChange?.(w, h);
    },
    [atTop, onContentSizeChange],
  );
  const handleScroll = useCallback(
    (e: NativeSyntheticEvent<NativeScrollEvent>) => {
      if (atTop) atTop.value = e.nativeEvent.contentOffset.y <= 0.5;
      onScroll?.(e);
    },
    [atTop, onScroll],
  );
  // The strip is the only pull feedback: no stretch or glow at the top edge.
  return <GestureScrollView {...props} onScroll={handleScroll} onLayout={handleLayout} onContentSizeChange={handleContentSize} requireToFail={pull?.pan} overScrollMode="never" />;
}
export const renderRefreshScroll = (props: ScrollViewProps) => <RefreshScroll {...props} />;

/**
 * Pull to refresh with the Maglev train, for Transfers and Feeds. Wrap the list and give it `renderRefreshScroll`.
 *
 * Pulling at the top opens a strip above the list: the train rolls in from the left in hard steps tied to the pull and
 * stops mid-line at the threshold, the track behind it fills. Past the threshold the line and the word turn to the
 * accent, the train hums and the phone ticks once. Let go there and the train sprints off, the strip settles to a
 * thin band, the refresh starts and the train crosses once. Let go early and it rolls back; nothing refreshes.
 * A refresh that outlasts the crossing keeps the still train and one word until it ends; one that ended during the
 * sprint skips the crossing. The train never holds the refresh. With "Remove animations" on it is the still train
 * and one word. The pull math runs on the UI thread; React only hears about the arm, the hold and the end.
 */
export function RefreshTrain({ onRefresh, children }: { onRefresh: () => Promise<unknown> | void; children: ReactNode }) {
  const { colors } = useTheme();
  const ink = useMarkInk();
  const reduce = useReduceMotion();
  const styles = useMemo(makeStyles, []);
  const [w, setW] = useState(0);
  const [armed, setArmed] = useState(false);
  // The crossing is over but the refresh is not (or motion is off): the still train and one word stay until it ends.
  const [settled, setSettled] = useState(false);

  const off = useSharedValue(0);
  const k = useSharedValue(0);
  const phase = useSharedValue(IDLE);
  const arm = useSharedValue(0);
  const hum = useSharedValue(0);
  const tracking = useSharedValue(false);
  const startOff = useSharedValue(0);
  const width = useSharedValue(0);
  const still = useSharedValue(reduce);
  const live = useSharedValue(false);
  const atTop = useSharedValue(true);
  // The pull listens only at the top and only while the strip is idle or being pulled; during the hold, sprint,
  // collapse and roll back a drag goes to the list. Switching it off mid-pull would cancel the pull, so PULL stays on.
  const canPull = useDerivedValue(() => atTop.value && (phase.value === IDLE || phase.value === PULL));

  const liveRef = useRef(false);
  const settledRef = useRef(false);
  const buzzed = useRef(false);
  const refreshRef = useRef(onRefresh);
  refreshRef.current = onRefresh;

  useEffect(() => {
    still.value = reduce;
  }, [reduce, still]);

  // Back to idle: the strip closes and every flag resets.
  const collapse = useCallback(() => {
    'worklet';
    phase.value = COLLAPSE;
    cancelAnimation(hum);
    k.value = 0;
    const done = () => {
      'worklet';
      phase.value = IDLE;
      arm.value = 0;
    };
    if (still.value) {
      off.value = 0;
      done();
    } else {
      off.value = withTiming(0, { duration: REFRESH_COLLAPSE_MS, easing: easeOut }, (fin) => {
        if (fin) done();
      });
    }
    scheduleOnRN(clearHold);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function clearHold() {
    settledRef.current = false;
    setSettled(false);
    setArmed(false);
  }
  // Shown from the start of a refresh with motion off, or when the crossing ends first.
  function hold() {
    if (!liveRef.current) {
      scheduleOnUI(collapse);
      return;
    }
    settledRef.current = true;
    setSettled(true);
    phase.value = HOLD;
  }
  function crossed() {
    hold();
  }
  function onArm(next: boolean) {
    setArmed(next);
    if (next && !buzzed.current) {
      buzzed.current = true;
      haptic('tap');
    }
  }
  function startPull() {
    buzzed.current = false;
  }
  function start() {
    liveRef.current = true;
    let pending: Promise<unknown>;
    try {
      pending = Promise.resolve(refreshRef.current());
    } catch {
      pending = Promise.resolve();
    }
    pending
      .catch(() => {})
      .finally(() => {
        liveRef.current = false;
        live.value = false;
        if (settledRef.current) scheduleOnUI(collapse);
      });
  }

  const pan = usePanGesture(
    useMemo(
      () => ({
        enabled: canPull,
        // Down only, and only at the top of the list: a drag up or sideways fails it at once and the list or row takes it.
        activeOffsetY: 8,
        failOffsetY: -8,
        failOffsetX: [-12, 12] as [number, number],
        onActivate: () => {
          'worklet';
          if (phase.value !== IDLE) return;
          tracking.value = true;
          phase.value = PULL;
          arm.value = 0;
          scheduleOnRN(startPull);
        },
        onUpdate: (e: { translationY: number }) => {
          'worklet';
          if (!tracking.value) return;
          const p = refreshPull(e.translationY);
          off.value = p;
          const next = refreshArmed(p, arm.value === 1);
          if (next === (arm.value === 1)) return;
          arm.value = next ? 1 : 0;
          if (next && !still.value) {
            hum.value = 0;
            hum.value = withRepeat(withTiming(HUM_X.length, { duration: REFRESH_HUM_MS * HUM_X.length, easing: Easing.linear }), -1);
          } else {
            cancelAnimation(hum);
            hum.value = 0;
          }
          scheduleOnRN(onArm, next);
        },
        onDeactivate: (e: { canceled: boolean }) => {
          'worklet';
          if (!tracking.value) return;
          tracking.value = false;
          cancelAnimation(hum);
          hum.value = 0;
          if (arm.value === 1 && !e.canceled) {
            live.value = true;
            scheduleOnRN(start);
            if (still.value) {
              off.value = REFRESH_STRIP_PX;
              phase.value = HOLD;
              scheduleOnRN(hold);
              return;
            }
            phase.value = SPRINT;
            k.value = 0;
            off.value = withTiming(REFRESH_STRIP_PX, { duration: REFRESH_SETTLE_MS, easing: easeOut });
            k.value = withTiming(1, { duration: REFRESH_SPRINT_MS, easing: Easing.linear }, (fin) => {
              if (!fin) return;
              // The refresh is already over: no crossing, the strip just closes.
              if (!live.value) {
                collapse();
                return;
              }
              phase.value = CROSS;
              k.value = 0;
              k.value = withTiming(1, { duration: REFRESH_TRAIN_MS, easing: Easing.linear }, (done) => {
                if (done) scheduleOnRN(crossed);
              });
            });
            return;
          }
          // Let go early: roll back, nothing refreshes.
          arm.value = 0;
          scheduleOnRN(onArm, false);
          if (still.value) {
            off.value = 0;
            phase.value = IDLE;
            return;
          }
          phase.value = BACK;
          startOff.value = off.value;
          k.value = 0;
          k.value = withTiming(1, { duration: REFRESH_BACK_MS, easing: Easing.linear });
          off.value = withTiming(0, { duration: REFRESH_BACK_MS, easing: easeOut }, (fin) => {
            if (fin && phase.value === BACK) phase.value = IDLE;
          });
        },
        onFinalize: () => {
          'worklet';
          // A pull that never reached onDeactivate (the touch was taken away): close the strip.
          if (!tracking.value) return;
          tracking.value = false;
          collapse();
        },
      }),
      // eslint-disable-next-line react-hooks/exhaustive-deps
      [],
    ),
  );
  const pull = useMemo(() => ({ pan, atTop }), [pan, atTop]);

  // The list slides down by `off` inside a clipping frame; the same padding at the bottom keeps its last row in view.
  const listStyle = useAnimatedStyle(() => ({ transform: [{ translateY: off.value }], paddingBottom: off.value }));
  const boxStyle = useAnimatedStyle(() => ({ transform: [{ translateY: off.value - BOX_H }] }));

  /** The train's x for the current phase, or null when it is not drawn. */
  const trainAt = (ph: number, kk: number, o: number, so: number, ww: number) => {
    'worklet';
    if (ph === PULL) return still.value ? trainMid(ww) : pullX(o, ww);
    if (ph === SPRINT) return sprintX(kk, ww);
    if (ph === CROSS) return trainLeft() + stepped(kk, REFRESH_TRAIN_STEPS) * (trainExit(ww) - trainLeft());
    if (ph === BACK) {
      const x0 = pullX(so, ww);
      const s = stepped(kk, REFRESH_BACK_STEPS);
      return x0 + s * s * (trainLeft() - x0);
    }
    return null;
  };

  const trainStyle = useAnimatedStyle(() => {
    const x = trainAt(phase.value, k.value, off.value, startOff.value, width.value);
    if (x === null) return { opacity: 0, transform: [{ translateX: 0 }, { translateY: 0 }] };
    const i = phase.value === PULL && arm.value === 1 && !still.value ? Math.floor(hum.value) % HUM_X.length : 0;
    return { opacity: 1, transform: [{ translateX: Math.round(x) + HUM_X[i] }, { translateY: HUM_Y[i] }] };
  });

  const full = () => {
    'worklet';
    return Math.max(0, width.value - INSET * 2);
  };
  const fillStyle = useAnimatedStyle(() => {
    const ph = phase.value;
    const lit = arm.value === 1 || ph === SPRINT;
    let fw = 0;
    if (ph === PULL && still.value) fw = arm.value === 1 ? full() : 0;
    else if (ph === PULL || ph === BACK || ph === SPRINT) {
      const x = trainAt(ph, k.value, off.value, startOff.value, width.value) ?? 0;
      fw = Math.min(full(), Math.max(0, x + TRAIN_W / 2 - INSET));
      if (ph === SPRINT) fw *= 1 - k.value * 0.6;
    }
    return { width: fw, backgroundColor: lit ? colors.accent : colors.download };
  }, [colors]);

  const trackStyle = useAnimatedStyle(() => ({ opacity: phase.value === IDLE || phase.value === HOLD ? 0 : 1 }));
  const wordStyle = useAnimatedStyle(() => ({
    opacity: phase.value === PULL || phase.value === BACK ? Math.min(1, Math.max(0, (off.value - REFRESH_WORD_PX) / 20)) : 0,
  }));

  const ghost0 = useGhost(0, phase, k, width);
  const ghost1 = useGhost(1, phase, k, width);
  const ghost2 = useGhost(2, phase, k, width);
  const line0 = useSpeedLine(0, phase, k, width);
  const line1 = useSpeedLine(1, phase, k, width);
  const line2 = useSpeedLine(2, phase, k, width);

  // RefreshControl is gone, so screen readers get the refresh as an action on the list.
  const onAccessibilityAction = () => {
    if (!liveRef.current) start();
  };

  const onLayout = (e: LayoutChangeEvent) => {
    atTop.value = true;
    const lw = e.nativeEvent.layout.width;
    width.value = lw;
    setW(lw);
  };

  return (
    <PullContext.Provider value={pull}>
      <GestureDetector gesture={pan}>
        <Animated.View
          style={styles.frame}
          onLayout={onLayout}
          accessibilityActions={[{ name: 'activate', label: refreshCopy.accessibilityAction }]}
          onAccessibilityAction={onAccessibilityAction}
        >
          <Animated.View style={[styles.list, listStyle]}>{children}</Animated.View>
          <Animated.View
            style={[styles.box, boxStyle]}
            pointerEvents="none"
            importantForAccessibility="no-hide-descendants"
            accessibilityElementsHidden
          >
            {settled ? (
              <View style={styles.still}>
                <Train ink={ink} />
                <Text style={[styles.word, { color: colors.textMuted }]}>{refreshCopy.checking}</Text>
              </View>
            ) : (
              <>
                <Animated.Text style={[styles.word, styles.pullWord, { color: armed ? colors.accentText : colors.textMuted }, wordStyle]}>
                  {armed ? refreshCopy.release : refreshCopy.pull}
                </Animated.Text>
                <Animated.View style={[styles.track, trackStyle]}>
                  <Svg width={Math.max(0, w - INSET * 2)} height={2}>
                    <Line x1={0} y1={1} x2={Math.max(0, w - INSET * 2)} y2={1} stroke={colors.border} strokeWidth={2} strokeDasharray="6 4" />
                  </Svg>
                </Animated.View>
                <Animated.View style={[styles.fill, fillStyle]} />
                {[line0, line1, line2].map((s, i) => (
                  <Animated.View key={`l${i}`} style={[styles.line, { bottom: LINE_BOTTOM[i], backgroundColor: ink.lines }, s]} />
                ))}
                {[ghost0, ghost1, ghost2].map((s, i) => (
                  <Animated.View key={`g${i}`} style={[styles.train, s]}>
                    <Train ink={ink} />
                  </Animated.View>
                ))}
                <Animated.View style={[styles.train, trainStyle]}>
                  <Train ink={ink} />
                </Animated.View>
              </>
            )}
          </Animated.View>
        </Animated.View>
      </GestureDetector>
    </PullContext.Provider>
  );
}

/** One afterimage of the sprint: where the train was `n + 1` steps ago. */
function useGhost(n: number, phase: SharedValue<number>, k: SharedValue<number>, width: SharedValue<number>) {
  return useAnimatedStyle(() => {
    if (phase.value !== SPRINT) return { opacity: 0, transform: [{ translateX: 0 }] };
    const i = Math.floor(Math.min(1, Math.max(0, k.value)) * REFRESH_SPRINT_STEPS) - (n + 1);
    if (i < 0) return { opacity: 0, transform: [{ translateX: 0 }] };
    return { opacity: GHOST_OPACITY[n], transform: [{ translateX: Math.round(sprintX(i / REFRESH_SPRINT_STEPS, width.value)) }] };
  });
}

/** One speed line behind the sprinting train; it grows as the train speeds up. */
function useSpeedLine(n: number, phase: SharedValue<number>, k: SharedValue<number>, width: SharedValue<number>) {
  return useAnimatedStyle(() => {
    if (phase.value !== SPRINT || k.value <= 0) return { opacity: 0, width: 0, transform: [{ translateX: 0 }] };
    const len = LINE_LEN[n] * (0.4 + k.value);
    const end = sprintX(k.value, width.value) + LINE_LEAD[n];
    const start = Math.max(INSET, end - len);
    return { opacity: LINE_OPACITY[n], width: Math.max(0, end - start), transform: [{ translateX: Math.round(start) }] };
  });
}

function Train({ ink }: { ink: { body: string; lines: string } }) {
  return (
    <Svg width={TRAIN_W} height={TRAIN_H} viewBox={MARK_VIEWBOX}>
      <Path d={MARK_LINES} fill={ink.lines} />
      <Path d={MARK_BODY} fill={ink.body} fillRule="evenodd" />
      <Path d={MARK_RAILS} fill={ink.lines} />
    </Svg>
  );
}

const makeStyles = () =>
  StyleSheet.create({
    frame: { flex: 1, overflow: 'hidden' },
    list: { flex: 1 },
    box: { position: 'absolute', top: 0, left: 0, right: 0, height: BOX_H },
    track: { position: 'absolute', left: INSET, right: INSET, bottom: TRACK_BOTTOM, height: 2 },
    fill: { position: 'absolute', left: INSET, bottom: TRACK_BOTTOM, height: 2 },
    line: { position: 'absolute', left: 0, height: 2 },
    train: { position: 'absolute', left: 0, bottom: TRAIN_BOTTOM },
    still: { position: 'absolute', left: 0, right: 0, bottom: 0, height: REFRESH_STRIP_PX, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: spacing.sm },
    word: { ...type.body, fontSize: type.size.sm },
    pullWord: { position: 'absolute', left: 0, right: 0, bottom: WORD_BOTTOM, textAlign: 'center' },
  });
