import React, { useEffect, useState } from 'react';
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
 * Buttons use tight side padding so a short label such as "Stay signed in" stays on one line at 360 dp.
 * When half the row is too narrow for a label (a small screen or a large font, or a label that measures as two
 * lines), the two wrap into a full-width stack with the main action on top, which is how they used to look. Screen readers meet the main action first in
 * both layouts, as before.
 */
export function ButtonPair({ children }: ButtonPairProps) {
  const { fontScale } = useWindowDimensions();
  const [stack, setStack] = useState(false);
  useEffect(() => setStack(false), [fontScale]);
  const basis = stack ? '100%' : MIN_HALF * Math.max(1, fontScale);
  const wrap = () => setStack(true);
  return (
    <View style={styles.row}>
      {React.Children.map(children, (child) => (child ? <View style={[styles.half, { flexBasis: basis }]}>{React.isValidElement(child) ? React.cloneElement(child as React.ReactElement<any>, { compact: !stack, onLabelWrap: wrap }) : child}</View> : null))}
    </View>
  );
}

const styles = StyleSheet.create({
  // row-reverse: the first child (the main action) lands on the right, and on top once the pair wraps.
  row: { flexDirection: 'row-reverse', flexWrap: 'wrap', gap: spacing.sm },
  half: { flexGrow: 1 },
});
