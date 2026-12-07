import React, { useMemo, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useTheme } from '../../context/ThemeContext';
import { ThemeColors, radius, spacing, touch, type } from '../../constants/theme';
import { StepSlider } from '../ui';
import { FocusAnchor, rowKey } from './settingsFocus';
import { Caption, InputSheet } from './SettingsParts';

export interface SliderTyping {
  /** Sheet title and subtitle. */
  title: string;
  subtitle?: string;
  unit?: string;
  decimal?: boolean;
  /** The value as it starts in the text field. */
  toText: (value: number) => string;
  /** The number for what was typed, or null when it is not allowed. */
  parse: (raw: string) => number | null;
  error: string;
}

/** The stop nearest to a value. A value past the last stop sits on the last stop. Infinity only matches an Infinity stop. */
export function nearestStop(stops: readonly number[], value: number): number {
  let best = 0;
  for (let i = 1; i < stops.length; i++) {
    if (Math.abs(stops[i] - value) < Math.abs(stops[best] - value)) best = i;
  }
  return best;
}

/**
 * A setting picked with a stepped slider. The current value shows beside the label; tapping it opens a field to type
 * any value the typing rules allow, which may sit between two stops (the thumb then rests on the nearest stop and the
 * text keeps the exact value).
 */
export function SliderSetting({
  label,
  caption,
  stops,
  value,
  format,
  onChange,
  typing,
}: {
  label: string;
  caption?: string;
  stops: readonly number[];
  value: number;
  format: (value: number) => string;
  onChange: (value: number) => void;
  typing: SliderTyping;
}) {
  const { colors } = useTheme();
  const s = useMemo(() => makeStyles(colors), [colors]);
  const [open, setOpen] = useState(false);
  const text = format(value);
  return (
    <FocusAnchor anchorKey={rowKey(label)}>
      <View style={s.group}>
        <View style={s.head}>
          <Text style={s.label}>{label}</Text>
          <Pressable
            onPress={() => setOpen(true)}
            accessibilityRole="button"
            accessibilityLabel={`${label}: ${text}`}
            accessibilityHint="Opens a field to type a value"
            style={({ pressed }) => [s.value, pressed && s.valuePressed]}
          >
            <Text style={s.valueText}>{text}</Text>
          </Pressable>
        </View>
        <StepSlider
          steps={stops.length}
          index={nearestStop(stops, value)}
          onChange={(i) => onChange(stops[i])}
          label={label}
          valueText={(i) => format(stops[i])}
        />
        {caption ? <Caption>{caption}</Caption> : null}
      </View>
      <InputSheet
        visible={open}
        title={typing.title}
        subtitle={typing.subtitle}
        initial={typing.toText(value)}
        unit={typing.unit}
        numeric
        decimal={typing.decimal}
        validate={(raw) => (typing.parse(raw) === null ? typing.error : null)}
        onClose={() => setOpen(false)}
        onSubmit={(raw) => {
          const n = typing.parse(raw);
          if (n !== null) onChange(n);
          setOpen(false);
        }}
      />
    </FocusAnchor>
  );
}

const makeStyles = (c: ThemeColors) =>
  StyleSheet.create({
    group: { padding: spacing.lg, gap: spacing.xs },
    head: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.md },
    label: { ...type.bodyStrong, fontSize: type.size.base, color: c.text, flexShrink: 1 },
    value: {
      minHeight: touch.min,
      minWidth: touch.min,
      paddingHorizontal: spacing.md,
      alignItems: 'center',
      justifyContent: 'center',
      borderRadius: radius.md,
      backgroundColor: c.surfaceRaised,
    },
    valuePressed: { opacity: 0.7 },
    valueText: { ...type.mono, fontSize: type.size.base, color: c.text },
  });
