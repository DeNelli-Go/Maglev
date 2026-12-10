import { useSyncExternalStore } from 'react';
import { AccessibilityInfo, AppState } from 'react-native';
import { maglevEngine } from 'maglev-engine';

/*
 * One app-wide reduce-motion flag. Every tab button and icon button reads it, so it is a
 * single shared subscription rather than one AccessibilityInfo listener per component.
 *
 * Two signals, either one is enough: React Native's flag (Android's transition animation scale at 0, which
 * Accessibility > Remove animations sets) and the animator duration scale at 0 (Developer options > Animator duration
 * scale off, which Android's own animations and Lottie follow). The second is read again whenever the app comes back,
 * since it is changed in Settings, outside the app.
 */
let reduceMotion = false;
let systemFlag = false;
let animatorsOff = false;
let started = false;
const listeners = new Set<() => void>();

function publish() {
  const next = systemFlag || animatorsOff;
  if (next === reduceMotion) return;
  reduceMotion = next;
  listeners.forEach((l) => l());
}

function setSystemFlag(next: boolean) {
  systemFlag = next;
  publish();
}

function readAnimators() {
  maglevEngine.animationsOff().then(
    (off) => {
      animatorsOff = off;
      publish();
    },
    () => {},
  );
}

function start() {
  if (started) return;
  started = true;
  AccessibilityInfo.isReduceMotionEnabled().then(setSystemFlag).catch(() => {});
  readAnimators();
  // Both live for the whole app; never removed.
  AccessibilityInfo.addEventListener('reduceMotionChanged', setSystemFlag);
  AppState.addEventListener('change', (s) => {
    if (s === 'active') readAnimators();
  });
}

function subscribe(listener: () => void) {
  start();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const snapshot = () => reduceMotion;

/** True when the system asks for less motion. Updates live. */
export function useReduceMotion(): boolean {
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}
