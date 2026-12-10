import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AccessibilityInfo, StyleSheet, Text, View, type LayoutChangeEvent, type NativeScrollEvent, type NativeSyntheticEvent, type ScrollViewProps } from 'react-native';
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
import { Button } from '../ui/Button';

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

type ScrollEvent = NativeSyntheticEvent<NativeScrollEvent>;

/**
 * The list's scroll view. It reports whether the list is at its top, so a pull can only start there, and it waits
 * for the pull to fail before it scrolls: a drag down at the top is the pull, any other drag scrolls as usual.
 * Pass it as `renderScrollComponent` of the list inside `RefreshTrain`.
 *
 * "At the top" comes only from offsets the scroll view reports. A layout or content size change says nothing about
 * where the list is (rows can load while it sits mid-list), so it never marks the top: that once let a mid-list drag
 * down open the strip instead of scrolling. The ends of a drag and of a fling are read too, because a throttled
 * scroll event can skip the last offset before the list comes to rest.
 */
function RefreshScroll(props: React.ComponentProps<typeof GestureScrollView>) {
  const pull = useContext(PullContext);
  const { onScroll, onScrollEndDrag, onMomentumScrollEnd, onLayout, onContentSizeChange } = props;
  const atTop = pull?.atTop;
  // A list that fits its viewport is at its top whatever offset was read last: when rows are removed the list can clamp
  // back to 0 without a scroll event, and the pull would stay off until the next drag.
  const viewH = useRef(0);
  const contentH = useRef(0);
  const markFits = useCallback(() => {
    if (atTop && viewH.current > 0 && contentH.current <= viewH.current + 0.5) atTop.value = true;
  }, [atTop]);
  const handleLayout = useCallback(
    (e: LayoutChangeEvent) => {
      viewH.current = e.nativeEvent.layout.height;
      markFits();
      onLayout?.(e);
    },
    [markFits, onLayout],
  );
  const handleContentSize = useCallback(
    (cw: number, ch: number) => {
      contentH.current = ch;
      markFits();
      onContentSizeChange?.(cw, ch);
    },
    [markFits, onContentSizeChange],
  );
  const handleScroll = useCallback(
    (e: ScrollEvent) => {
      if (atTop) atTop.value = e.nativeEvent.contentOffset.y <= 0.5;
      onScroll?.(e);
    },
    [atTop, onScroll],
  );
  const handleDragEnd = useCallback(
    (e: ScrollEvent) => {
      if (atTop) atTop.value = e.nativeEvent.contentOffset.y <= 0.5;
      onScrollEndDrag?.(e);
    },
    [atTop, onScrollEndDrag],
  );
  const handleFlingEnd = useCallback(
    (e: ScrollEvent) => {
      if (atTop) atTop.value = e.nativeEvent.contentOffset.y <= 0.5;
      onMomentumScrollEnd?.(e);
    },
    [atTop, onMomentumScrollEnd],
  );
  // The strip is the only pull feedback: no stretch or glow at the top edge.
  return (
    <GestureScrollView
      {...props}
      onScroll={handleScroll}
      onScrollEndDrag={handleDragEnd}
      onMomentumScrollEnd={handleFlingEnd}
      onLayout={handleLayout}
      onContentSizeChange={handleContentSize}
      // The list's own throttle can skip the offset that reaches the top; read every frame here.
      scrollEventThrottle={16}
      requireToFail={pull?.pan}
      overScrollMode="never"
    />
  );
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
 *
 * A screen reader cannot pull, so while one is on a Refresh button sits above the list. It opens the same band, and
 * the start and the end of every refresh are spoken. The list's frame also carries a Refresh action for any other
 * assistive service. `onRefresh` rejects or resolves `false` when the refresh failed, and that is spoken too.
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
  // A refresh is running: the band stays open, so the list gets a fixed inset at its foot to keep its last row in view.
  const [busy, setBusy] = useState(false);
  const reader = useScreenReader();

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
  // The pull listens only at the top, never while a refresh runs, and only while the strip is idle or being pulled;
  // during the hold, sprint, collapse and roll back a drag goes to the list. Switching it off mid-pull would cancel
  // the pull, so PULL stays on.
  const canPull = useDerivedValue(() => atTop.value && !live.value && (phase.value === IDLE || phase.value === PULL));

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
      scheduleOnRN(endBusy);
    } else {
      // The inset stays until the list is back up, so its last row is not clipped while the band closes.
      off.value = withTiming(0, { duration: REFRESH_COLLAPSE_MS, easing: easeOut }, (fin) => {
        if (fin) done();
        scheduleOnRN(endBusy);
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
  function endBusy() {
    setBusy(false);
  }
  // A refresh that ended without the band ever holding (the button pressed while the strip was still moving, so it
  // never opened). The sprint, the crossing and a hold still on its way close the band themselves, and a collapse
  // drops the inset when it ends; in any other phase nothing will, so the inset goes now.
  const endUnheld = useCallback(() => {
    'worklet';
    const ph = phase.value;
    if (ph === SPRINT || ph === CROSS || ph === HOLD || ph === COLLAPSE) return;
    scheduleOnRN(endBusy);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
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
  // One refresh at a time: a second start while one runs would end the hold when the first one ends.
  function start() {
    if (liveRef.current) return;
    liveRef.current = true;
    live.value = true;
    setBusy(true);
    AccessibilityInfo.announceForAccessibility(refreshCopy.refreshing);
    let pending: Promise<unknown>;
    try {
      pending = Promise.resolve(refreshRef.current());
    } catch (e) {
      pending = Promise.reject(e);
    }
    pending
      .then(
        (res) => res !== false,
        () => false,
      )
      .then((ok) => AccessibilityInfo.announceForAccessibility(ok ? refreshCopy.refreshed : refreshCopy.failed))
      .finally(() => {
        liveRef.current = false;
        live.value = false;
        if (settledRef.current) scheduleOnUI(collapse);
        else scheduleOnUI(endUnheld);
      });
  }
  // The band opens straight to the still train and one word: there was no pull, so there is no sprint or crossing.
  const openBand = useCallback(() => {
    'worklet';
    // A pull already under way carries this refresh with its own sprint and crossing.
    if (phase.value !== IDLE) return;
    phase.value = HOLD;
    off.value = still.value ? REFRESH_STRIP_PX : withTiming(REFRESH_STRIP_PX, { duration: REFRESH_SETTLE_MS, easing: easeOut });
    scheduleOnRN(hold);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // The Refresh button for screen readers.
  function startFromButton() {
    if (liveRef.current) return;
    start();
    scheduleOnUI(openBand);
  }
  const onAccessibilityAction = (e: { nativeEvent: { actionName: string } }) => {
    if (e.nativeEvent.actionName === 'activate') startFromButton();
  };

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

  // The list slides down by `off` inside a clipping frame. Only a transform moves per frame, so the list never
  // re-lays out during a pull; its foot is clipped while the finger is down, and the fixed `busy` inset covers the
  // band for as long as it stays open.
  const listStyle = useAnimatedStyle(() => ({ transform: [{ translateY: off.value }] }));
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

  const onLayout = (e: LayoutChangeEvent) => {
    const lw = e.nativeEvent.layout.width;
    width.value = lw;
    setW(lw);
  };

  return (
    <PullContext.Provider value={pull}>
      {reader ? (
        <View style={styles.readerRow}>
          <Button label={refreshCopy.accessibilityAction} variant="ghost" loading={busy} onPress={startFromButton} />
        </View>
      ) : null}
      <GestureDetector gesture={pan}>
        <Animated.View
          style={styles.frame}
          onLayout={onLayout}
          accessibilityActions={[{ name: 'activate', label: refreshCopy.accessibilityAction }]}
          onAccessibilityAction={onAccessibilityAction}
        >
          <Animated.View style={[styles.list, busy && styles.inset, listStyle]}>{children}</Animated.View>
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

/** Whether a screen reader (TalkBack) is on, kept current while the screen is open. */
function useScreenReader(): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => {
    let alive = true;
    AccessibilityInfo.isScreenReaderEnabled()
      .then((v) => alive && setOn(v))
      .catch(() => {});
    const sub = AccessibilityInfo.addEventListener('screenReaderChanged', setOn);
    return () => {
      alive = false;
      sub.remove();
    };
  }, []);
  return on;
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
    inset: { paddingBottom: REFRESH_STRIP_PX },
    readerRow: { flexDirection: 'row', justifyContent: 'flex-end', paddingHorizontal: spacing.lg },
    box: { position: 'absolute', top: 0, left: 0, right: 0, height: BOX_H },
    track: { position: 'absolute', left: INSET, right: INSET, bottom: TRACK_BOTTOM, height: 2 },
    fill: { position: 'absolute', left: INSET, bottom: TRACK_BOTTOM, height: 2 },
    line: { position: 'absolute', left: 0, height: 2 },
    train: { position: 'absolute', left: 0, bottom: TRAIN_BOTTOM },
    still: { position: 'absolute', left: 0, right: 0, bottom: 0, height: REFRESH_STRIP_PX, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: spacing.sm },
    word: { ...type.body, fontSize: type.size.sm },
    pullWord: { position: 'absolute', left: 0, right: 0, bottom: WORD_BOTTOM, textAlign: 'center' },
  });
