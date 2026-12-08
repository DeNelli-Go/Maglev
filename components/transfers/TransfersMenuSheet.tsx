import React, { useMemo } from 'react';
import { StyleSheet, View } from 'react-native';
import { ListRow, Sheet } from '../ui';
import { StopMaglevRow } from '../settings/StopMaglev';
import { useTheme } from '../../context/ThemeContext';
import { ThemeColors, spacing } from '../../constants/theme';
import { transfersMenuCopy as copy } from '../../constants/copy';

export interface TransfersMenuSheetProps {
  visible: boolean;
  onClose: () => void;
  /** The header button that opened the menu, so focus goes back to it on close. */
  returnFocusRef?: React.RefObject<any>;
  /** Something is running: Pause all applies. */
  canPause: boolean;
  /** Something is paused: Resume all applies. */
  canResume: boolean;
  /** The list has at least one row to start a selection on. */
  canSelect: boolean;
  finishedCount: number;
  onPauseAll: () => void;
  onResumeAll: () => void;
  onSelect: () => void;
  onClearFinished: () => void;
  onOpenFolder: () => void;
  onStop: () => void;
}

/**
 * The Transfers header menu. Pause all and Resume all show only when they would do something, so the menu never
 * offers a dead row for them; Select and Clear finished stay put (dimmed when empty) so their place does not jump.
 * Stop Maglev sits last behind a rule because it is the one row that ends everything.
 */
export function TransfersMenuSheet(p: TransfersMenuSheetProps) {
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  // Close first, then act: the sheet that follows (Clear finished, Stop) opens on a free screen.
  const run = (fn: () => void) => () => {
    p.onClose();
    fn();
  };
  return (
    <Sheet visible={p.visible} onClose={p.onClose} title={copy.title} stableHeight returnFocusRef={p.returnFocusRef}>
      {p.canPause ? (
        <ListRow icon="pause" title={copy.pauseAll} subtitle={copy.pauseAllBody} accessibilityLabel={copy.pauseAll} onPress={run(p.onPauseAll)} />
      ) : null}
      {p.canResume ? (
        <ListRow icon="play" title={copy.resumeAll} subtitle={copy.resumeAllBody} accessibilityLabel={copy.resumeAll} onPress={run(p.onResumeAll)} />
      ) : null}
      <ListRow icon="select" title={copy.select} subtitle={copy.selectBody} accessibilityLabel={copy.select} disabled={!p.canSelect} onPress={run(p.onSelect)} />
      <ListRow
        icon="trash"
        title={copy.clearFinished}
        subtitle={p.finishedCount > 0 ? copy.clearFinishedBody : copy.clearFinishedNone}
        accessibilityLabel={copy.clearFinished}
        disabled={p.finishedCount === 0}
        onPress={run(p.onClearFinished)}
      />
      <ListRow icon="folder" title={copy.openFolder} subtitle={copy.openFolderBody} accessibilityLabel={copy.openFolder} onPress={run(p.onOpenFolder)} />
      <View style={styles.rule} accessibilityElementsHidden importantForAccessibility="no-hide-descendants" />
      <StopMaglevRow onPress={run(p.onStop)} />
    </Sheet>
  );
}

const makeStyles = (c: ThemeColors) =>
  StyleSheet.create({
    rule: { height: StyleSheet.hairlineWidth, backgroundColor: c.border, marginVertical: spacing.sm },
  });
