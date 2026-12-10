import React from 'react';
import { Button, ButtonPair, Sheet } from '../ui';
import { clearFinishedCopy } from './model';

export interface ClearFinishedSheetProps {
  visible: boolean;
  count: number;
  onClose: () => void;
  onConfirm: () => void;
}

/** Confirms removing finished transfers from the list. Files are never deleted. */
export function ClearFinishedSheet({ visible, count, onClose, onConfirm }: ClearFinishedSheetProps) {
  const copy = clearFinishedCopy(count);
  return (
    <Sheet visible={visible} onClose={onClose} title={copy.title} subtitle={copy.body}>
      <ButtonPair>
        <Button label={copy.confirm} icon="check" fullWidth onPress={onConfirm} />
        <Button label="Cancel" variant="ghost" fullWidth onPress={onClose} />
      </ButtonPair>
    </Sheet>
  );
}