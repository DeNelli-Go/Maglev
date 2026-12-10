import React from 'react';
import { StyleSheet, View } from 'react-native';
import { useSegments } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useEngineActions, useEngineNotice } from '../../context/EngineContext';
import { spacing } from '../../constants/theme';
import { Banner } from './Banner';

/** Bottom of the tab bar (56) plus a gap. Matches where Transfers used to place its own notice. */
const TAB_BAR_CLEARANCE = 56 + spacing.sm;

/** Full-screen lists that have no tab bar under them: the notice sits at the bottom edge instead of floating over a row. */
const NO_TAB_BAR_SCREENS = new Set(['browser-history', 'browser-bookmarks']);

/**
 * The one place engine notices ("Added to Transfers.", "Link copied.", Undo after a remove) show.
 * It sits at the app root so every screen and sheet can raise one. It is a one-line snackbar: the message, then its
 * action (Undo, Retry…) inline, kept until the engine times it out, or a dismiss button for a plain one.
 */
export function NoticeHost() {
  const { notice } = useEngineNotice();
  const { dismissNotice } = useEngineActions();
  const insets = useSafeAreaInsets();
  const screen = useSegments()[0];
  if (!notice) return null;
  const clearance = NO_TAB_BAR_SCREENS.has(screen) ? 0 : TAB_BAR_CLEARANCE;
  return (
    <View style={[styles.wrap, { bottom: insets.bottom + spacing.lg + clearance }]} pointerEvents="box-none">
      <Banner
        tone="neutral"
        compact
        title={notice.message}
        actionLabel={notice.actionLabel}
        onAction={notice.onAction}
        onDismiss={notice.actionLabel ? undefined : dismissNotice}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { position: 'absolute', left: spacing.lg, right: spacing.lg },
});
