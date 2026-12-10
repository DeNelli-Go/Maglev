import React, { useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { spacing } from '../../constants/theme';
import { formatBytes } from '../../constants/format';
import { Button, ButtonPair, Sheet } from '../ui';

export interface DeleteSheetProps {
  visible: boolean;
  count: number;
  /** Bytes on disk for the selected transfers, shown before files are deleted. */
  bytes: number;
  onClose: () => void;
  /** `false` removes from the list and keeps the files (undoable). `true` deletes the files. */
  onConfirm: (deleteFiles: boolean) => void;
  /** One more sentence under the first question, such as what else the removal does. */
  note?: string | null;
  /** The caller knows no file exists (a download that failed before its first byte). Zero bytes alone is not proof: a preallocated or partial file still deletes. */
  noFiles?: boolean;
}

/** Remove keeps files and acts at once (the screen offers Undo). Deleting files asks again, with the size. */
export function DeleteSheet({ visible, count, bytes, onClose, onConfirm, note = null, noFiles = false }: DeleteSheetProps) {
  const [confirming, setConfirming] = useState(false);
  useEffect(() => {
    if (!visible) setConfirming(false);
  }, [visible]);

  const noun = count === 1 ? '1 transfer' : `${count} transfers`;
  const size = bytes > 0 ? formatBytes(bytes) : null;

  // Nothing on disk: there are no files to keep or delete, so the question is only about the list.
  if (noFiles) {
    return (
      <Sheet visible={visible} onClose={onClose} title={`Remove ${noun}?`} subtitle={note ? `Nothing was downloaded, so there are no files to delete. ${note}` : 'Nothing was downloaded, so there are no files to delete.'}>
        <View style={styles.stack}>
          <ButtonPair>
            <Button label="Remove" variant="danger" icon="trash" fullWidth onPress={() => onConfirm(false)} />
            <Button label="Cancel" variant="ghost" fullWidth onPress={onClose} />
          </ButtonPair>
        </View>
      </Sheet>
    );
  }

  if (confirming) {
    return (
      <Sheet
        visible={visible}
        onClose={onClose}
        title={`Delete ${noun} and files?`}
        subtitle={size ? `This permanently deletes ${size} from your device.` : 'This permanently deletes the downloaded files.'}
      >
        <View style={styles.stack}>
          <ButtonPair>
            <Button label={size ? `Delete ${size}` : 'Delete files'} variant="danger" icon="trash" fullWidth onPress={() => onConfirm(true)} />
            <Button label="Cancel" variant="ghost" fullWidth onPress={onClose} />
          </ButtonPair>
        </View>
      </Sheet>
    );
  }

  return (
    <Sheet visible={visible} onClose={onClose} title={`Remove ${noun}?`} subtitle={note ? `Downloaded files can stay on your device or be deleted too. ${note}` : 'Downloaded files can stay on your device or be deleted too.'}>
      <View style={styles.stack}>
        <ButtonPair>
          <Button label="Remove and delete files" variant="danger" icon="trash" fullWidth onPress={() => setConfirming(true)} />
          <Button label="Remove (keep files)" variant="secondary" fullWidth onPress={() => onConfirm(false)} />
        </ButtonPair>
        <Button label="Cancel" variant="ghost" fullWidth onPress={onClose} />
      </View>
    </Sheet>
  );
}

const styles = StyleSheet.create({ stack: { gap: spacing.sm } });
