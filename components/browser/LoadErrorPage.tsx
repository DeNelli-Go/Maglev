import React, { useMemo } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { useTheme } from '../../context/ThemeContext';
import { ThemeColors, radius, spacing, type } from '../../constants/theme';
import { loadErrorCopy } from '../../constants/copy';
import type { BrowserLoadErrorKind } from 'maglev-engine';
import { PixelIcon } from '../PixelIcon';
import { Button } from '../ui';

export interface LoadErrorPageProps {
  url: string;
  kind: BrowserLoadErrorKind;
  /** Try again is running: the page stays until the new load shows something. */
  busy?: boolean;
  onTryAgain: () => void;
  onGoBack: () => void;
}

/**
 * Shown in place of a page that never loaded (no such site, no connection, refused). It covers WebView's own raw
 * error page, which names a net:: code and clips its picture. Try again is the one lime button.
 */
export function LoadErrorPage({ url, kind, busy = false, onTryAgain, onGoBack }: LoadErrorPageProps) {
  const { colors } = useTheme();
  const s = useMemo(() => makeStyles(colors), [colors]);
  const c = loadErrorCopy[kind];
  return (
    <ScrollView style={s.root} contentContainerStyle={s.content}>
      <PixelIcon name="warning" size={48} color={colors.warning} />
      <Text style={s.title} accessibilityRole="header">
        {c.title}
      </Text>
      <Text style={s.body}>{c.body}</Text>
      <View style={s.urlBox}>
        <Text style={s.url} numberOfLines={2} ellipsizeMode="middle">
          {url}
        </Text>
      </View>
      <View style={s.actions}>
        <Button label={loadErrorCopy.tryAgain} icon="retry" loading={busy} fullWidth onPress={onTryAgain} />
        <Button label={loadErrorCopy.goBack} variant="secondary" fullWidth onPress={onGoBack} />
      </View>
    </ScrollView>
  );
}

const makeStyles = (c: ThemeColors) =>
  StyleSheet.create({
    root: { ...StyleSheet.absoluteFill, backgroundColor: c.bg },
    content: { flexGrow: 1, justifyContent: 'center', padding: spacing.xl, gap: spacing.md },
    title: { ...type.heading, fontSize: type.size.xl, color: c.text },
    body: { ...type.body, fontSize: type.size.md, lineHeight: 21, color: c.textMuted },
    urlBox: {
      borderWidth: 1,
      borderColor: c.border,
      borderRadius: radius.md,
      backgroundColor: c.surface,
      padding: spacing.md,
    },
    url: { ...type.mono, fontSize: type.size.sm, color: c.text },
    actions: { gap: spacing.sm, marginTop: spacing.sm },
  });
