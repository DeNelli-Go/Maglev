import React from 'react';
import { StyleSheet, View, useWindowDimensions } from 'react-native';
import { spacing } from '../../constants/theme';

export interface ButtonPairProps {
  /** Two `Button`s, the main one first (it sits on the right), then Cancel or Close (on the left). */
  children: React.ReactNode;
}

/** The narrowest a half gets, in points at the default font size, before the two buttons stack. */
const MIN_HALF = 132;

/**
 * Two short actions side by side in one row, each half the width: the main action on the right, Cancel on the left.
 * When half the row is too narrow for a label (a small screen or a large font), the two wrap into a full-width
 * stack with the main action on top, which is how they used to look. Screen readers meet the main action first in
 * both layouts, as before.
 */
export function ButtonPair({ children }: ButtonPairProps) {
  const { fontScale } = useWindowDimensions();
  const basis = MIN_HALF * Math.max(1, fontScale);
  return (
    <View style={styles.row}>
      {React.Children.map(children, (child) => (child ? <View style={[styles.half, { flexBasis: basis }]}>{child}</View> : null))}
    </View>
  );
}

const styles = StyleSheet.create({
  // row-reverse: the first child (the main action) lands on the right, and on top once the pair wraps.
  row: { flexDirection: 'row-reverse', flexWrap: 'wrap', gap: spacing.sm },
  half: { flexGrow: 1 },
});
