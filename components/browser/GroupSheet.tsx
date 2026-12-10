import React, { useEffect, useMemo, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useTheme } from '../../context/ThemeContext';
import { ThemeColors, radius, spacing, touch, type } from '../../constants/theme';
import { browserTabs } from '../../constants/copy';
import { haptic } from '../../constants/haptics';
import { GROUP_COLORS, GROUP_NAME_MAX, type GroupColor, type GroupMeta } from '../../utils/browser/tabs';
import { PixelIcon } from '../PixelIcon';
import { Button, PressableScale, Sheet, TextField } from '../ui';

const G = browserTabs.groups;

export interface GroupSheetProps {
  visible: boolean;
  /** 'create' makes a group ("New tab group", "Create group"); 'edit' changes one ("Edit group", "Done"). */
  mode: 'create' | 'edit';
  /** The name and colour the sheet opens with. */
  initial: { name: string; color: GroupColor };
  /** 'name' puts the cursor in the name field (Rename); 'colour' leaves the keyboard down (Change colour). */
  focus?: 'name' | 'colour';
  onSubmit: (meta: GroupMeta) => void;
  onClose: () => void;
  /** The control that opened the sheet gets focus back. */
  returnFocusRef?: React.RefObject<any>;
}

/** The create and edit sheet: an optional name and one of the nine colours. */
export function GroupSheet({ visible, mode, initial, focus, onSubmit, onClose, returnFocusRef }: GroupSheetProps) {
  const { colors } = useTheme();
  const s = useMemo(() => makeStyles(colors), [colors]);
  const [name, setName] = useState(initial.name);
  const [color, setColor] = useState<GroupColor>(initial.color);

  useEffect(() => {
    if (!visible) return;
    setName(initial.name);
    setColor(initial.color);
    // Only when the sheet opens: later changes must not overwrite what is being typed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible]);

  const submit = () => {
    haptic('select');
    onSubmit({ name: name.trim(), color });
  };

  return (
    <Sheet visible={visible} onClose={onClose} title={mode === 'create' ? G.newGroup : G.editGroup} returnFocusRef={returnFocusRef} testID="group-sheet">
      <View style={s.body}>
        <TextField
          label={G.nameLabel}
          placeholder={G.namePlaceholder}
          value={name}
          onChangeText={setName}
          maxLength={GROUP_NAME_MAX}
          autoFocus={focus === 'name'}
          onSubmitEditing={submit}
          returnKeyType="done"
          onSurface
          autoCapitalize="sentences"
        />
        <Text style={s.label}>{G.colourLabel}</Text>
        <View style={s.swatches} accessibilityRole="radiogroup" accessibilityLabel={G.colourLabel}>
          {GROUP_COLORS.map((c) => {
            const selected = c === color;
            return (
              <PressableScale
                key={c}
                onPress={() => {
                  if (selected) return;
                  haptic('select');
                  setColor(c);
                }}
                accessibilityRole="radio"
                accessibilityLabel={G.colours[c]}
                accessibilityState={{ selected, checked: selected }}
                style={s.item}
              >
                <View style={[s.ring, selected && { borderColor: colors.text }]}>
                  <View style={[s.dot, { backgroundColor: colors.groups[c] }]}>
                    {selected ? <PixelIcon name="check" size={16} color={colors.onAccent} /> : null}
                  </View>
                </View>
                <Text style={[s.swatchLabel, selected && { color: colors.text }]} numberOfLines={1}>
                  {G.colours[c]}
                </Text>
              </PressableScale>
            );
          })}
        </View>
        <Button label={mode === 'create' ? G.create : G.done} onPress={submit} fullWidth />
      </View>
    </Sheet>
  );
}

const makeStyles = (c: ThemeColors) =>
  StyleSheet.create({
    body: { gap: spacing.md, paddingBottom: spacing.md },
    label: { ...type.bodyStrong, fontSize: type.size.base, color: c.text },
    // Two rows: five then four. Each item is a fifth of the row, so nine 44 dp targets fit a 360 dp screen.
    swatches: { flexDirection: 'row', flexWrap: 'wrap', rowGap: spacing.md },
    item: { width: '20%', alignItems: 'center', gap: spacing.xs },
    ring: {
      width: touch.min,
      height: touch.min,
      borderRadius: radius.pill,
      borderWidth: 2,
      borderColor: 'transparent',
      alignItems: 'center',
      justifyContent: 'center',
    },
    dot: { width: 24, height: 24, borderRadius: radius.pill, alignItems: 'center', justifyContent: 'center' },
    swatchLabel: { ...type.body, fontSize: type.size.sm, color: c.textMuted },
  });
