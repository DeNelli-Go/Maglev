import React, { useMemo } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useTheme } from '../../context/ThemeContext';
import { ThemeColors, radius, spacing, type } from '../../constants/theme';
import { notificationPreviewCopy as copy } from '../../constants/copy';
import { MaglevMark } from '../brand/MaglevMark';

export type NotificationPreviewKind = 'summary' | 'each';

type File = (typeof copy.files)[number];

/**
 * A small drawn notification shade labelled "Example": the app mark, the real notification words and a bar. Static on purpose
 * (nothing moves, so it needs no reduce-motion branch) and hidden from screen readers; the card around it
 * carries the words. `bigOwn` adds one separate big download under the summary.
 */
export function NotificationPreview({ kind, bigOwn = false }: { kind: NotificationPreviewKind; bigOwn?: boolean }) {
  const { colors } = useTheme();
  const s = useMemo(() => makeStyles(colors), [colors]);

  const notice = (title: string, text: string, pct?: number, actions: readonly string[] = [], rows: readonly File[] = []) => (
    <View style={s.notice} key={title}>
      <View style={s.head}>
        <MaglevMark height={9} />
        <Text style={s.app}>{copy.appName}</Text>
      </View>
      <Text style={s.title} numberOfLines={2}>
        {title}
      </Text>
      {text ? (
        <Text style={s.text} numberOfLines={1}>
          {text}
        </Text>
      ) : null}
      {pct !== undefined ? (
        <View style={s.track}>
          <View style={[s.fill, { width: `${pct}%` }]} />
        </View>
      ) : null}
      {rows.map((r) => (
        <Text key={r.file} style={s.text} numberOfLines={1}>
          {r.file} · {r.pct}%
        </Text>
      ))}
      {actions.length ? (
        <View style={s.actions}>
          {actions.map((a) => (
            <Text key={a} style={s.action}>
              {a}
            </Text>
          ))}
        </View>
      ) : null}
    </View>
  );
  const child = (f: File) => notice(f.file, f.text, f.pct, [copy.pause, copy.cancel]);
  // The bar is the mean of the rows under it, so the two never disagree.
  const avg = (rows: readonly File[]) => Math.round(rows.reduce((n, r) => n + r.pct, 0) / rows.length);
  const summaryActions = [copy.pauseAll, copy.openMaglev];
  const [first, second, third] = copy.files;

  let body: React.ReactNode;
  if (kind === 'each') {
    body = (
      <>
        {notice(copy.eachSummaryTitle, copy.eachSummaryText)}
        {child(first)}
        {child(second)}
        {child(third)}
      </>
    );
  } else if (bigOwn) {
    body = (
      <>
        {notice(copy.bigSummaryTitle, '', avg([first, second]), summaryActions, [first, second])}
        {child(third)}
      </>
    );
  } else {
    body = notice(copy.summaryTitle, '', avg(copy.files), summaryActions, copy.files);
  }

  return (
    <View style={s.shade} pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <Text style={s.example}>{copy.example}</Text>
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
    example: { ...type.body, fontSize: type.size.sm, color: c.textFaint, paddingHorizontal: spacing.xs },
  });
