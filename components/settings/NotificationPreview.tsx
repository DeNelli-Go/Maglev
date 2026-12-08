import React, { useMemo } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useTheme } from '../../context/ThemeContext';
import { ThemeColors, radius, spacing, type } from '../../constants/theme';
import { notificationPreviewCopy as copy } from '../../constants/copy';
import { MaglevMark } from '../brand/MaglevMark';

export type NotificationPreviewKind = 'summary' | 'each';

type File = (typeof copy.files)[number];

/**
 * A small drawn notification shade: the app mark, the real notification words and a bar. Static on purpose
 * (nothing moves, so it needs no reduce-motion branch) and hidden from screen readers; the card around it
 * carries the words. `bigOwn` adds one separate big download under the summary.
 */
export function NotificationPreview({ kind, bigOwn = false }: { kind: NotificationPreviewKind; bigOwn?: boolean }) {
  const { colors } = useTheme();
  const s = useMemo(() => makeStyles(colors), [colors]);

  const notice = (title: string, text: string, pct?: number, actions = false) => (
    <View style={s.notice} key={title}>
      <View style={s.head}>
        <MaglevMark height={9} />
        <Text style={s.app}>{copy.appName}</Text>
      </View>
      <Text style={s.title} numberOfLines={1}>
        {title}
      </Text>
      <Text style={s.text} numberOfLines={1}>
        {text}
      </Text>
      {pct !== undefined ? (
        <View style={s.track}>
          <View style={[s.fill, { width: `${pct}%` }]} />
        </View>
      ) : null}
      {actions ? (
        <View style={s.actions}>
          <Text style={s.action}>{copy.pause}</Text>
          <Text style={s.action}>{copy.cancel}</Text>
        </View>
      ) : null}
    </View>
  );
  const child = (f: File) => notice(f.file, f.text, f.pct, true);
  const [first, second, third] = copy.files;

  let body: React.ReactNode;
  if (kind === 'each') {
    body = (
      <>
        <Text style={s.group}>{copy.eachSummaryTitle}</Text>
        {child(first)}
        {child(second)}
        {child(third)}
      </>
    );
  } else if (bigOwn) {
    body = (
      <>
        {notice(copy.bigSummaryTitle, copy.bigSummaryText, 56)}
        {child(third)}
      </>
    );
  } else {
    body = notice(copy.summaryTitle, copy.summaryText, 56);
  }

  return (
    <View style={s.shade} pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      {body}
    </View>
  );
}

const makeStyles = (c: ThemeColors) =>
  StyleSheet.create({
    shade: { gap: spacing.xs + 2, padding: spacing.sm, borderRadius: radius.md, backgroundColor: c.bg, borderWidth: 1, borderColor: c.border },
    notice: { gap: 2, padding: spacing.sm, borderRadius: radius.sm, backgroundColor: c.surface, borderWidth: 1, borderColor: c.border },
    head: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs + 2 },
    app: { ...type.body, fontSize: type.size.sm, color: c.textFaint },
    title: { ...type.bodyStrong, fontSize: type.size.sm, color: c.text },
    text: { ...type.body, fontSize: type.size.sm, color: c.textMuted },
    track: { height: 4, marginTop: spacing.xs, backgroundColor: c.border, borderRadius: radius.pill, overflow: 'hidden' },
    fill: { height: 4, backgroundColor: c.download },
    actions: { flexDirection: 'row', gap: spacing.md, marginTop: spacing.xs },
    action: { ...type.bodyStrong, fontSize: type.size.sm, color: c.accentText },
    group: { ...type.bodyStrong, fontSize: type.size.sm, color: c.textMuted, paddingHorizontal: spacing.xs },
  });
