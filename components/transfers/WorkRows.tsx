import React, { useMemo } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import type { VideoJob, VideoQueue } from 'maglev-engine';
import { useTheme } from '../../context/ThemeContext';
import { ThemeColors, radius, spacing, type } from '../../constants/theme';
import { PLAYLIST_COPY as C, linkBatchCopy as BC, quickShareCopy, signInCopy, workRowCopy } from '../../constants/copy';
import { Button, PressableScale, ProgressBar, type ButtonVariant } from '../ui';
import { addedCount, canTryWithAccount, needAccountCount, retryableEntries } from '../../utils/videoPlaylist';
import { isPostLink, videoSiteErrorMessage } from '../../utils/videoSites';
import { isSignInCode } from '../../utils/signIn';
import { openBrowser } from '../../utils/browser/openBrowser';
import type { TransferFilter } from './model';
import { batchCanUndo, batchDone, listStoppedLine, queueAllAdded, queueLive, type VideoWork } from './useVideoWork';

type Tone = 'muted' | 'download' | 'warning' | 'danger';

interface RowButton {
  label: string;
  onPress: () => void;
  variant: ButtonVariant;
  /** A call for this queue is in flight: one tap at a time. */
  disabled?: boolean;
}

export interface WorkRow {
  key: string;
  /** Still working (adding, reading, removing): shown under Active. The rest ended with something to fix. */
  working: boolean;
  name: string;
  line: string;
  tone: Tone;
  /** 0 to 1, or null for no bar. */
  progress: number | null;
  indeterminate: boolean;
  buttons: RowButton[];
  onPress?: () => void;
}

/**
 * Which rows a filter pill shows: work still going under Downloading, work that needs you under Errors. Seeding,
 * Paused and Done show none (a batch that finished well is a toast, not a row).
 */
export function rowShown(working: boolean, filter: TransferFilter): boolean {
  if (filter === 'all') return true;
  if (filter === 'downloading') return working;
  if (filter === 'errors') return !working;
  return false;
}

/**
 * One row per playlist queue, link batch and shared-video job that has something to show, in the list above the
 * transfers. A queue that went in whole is not a row: it was a toast.
 */
export function useWorkRows(work: VideoWork): WorkRow[] {
  const router = useRouter();
  const { queues, jobs, busy, retryRefused } = work;
  return useMemo(() => {
    const now = Date.now();
    const openQueue = (id: string) => router.push({ pathname: '/choose-videos', params: { queue: id } });
    const rows: WorkRow[] = [];
    queues.forEach((q, at) => {
      if (queueAllAdded(q)) return;
      const off = !!busy[q.id];
      const canUndo = batchCanUndo(q, now);
      const undo: RowButton[] = canUndo ? [{ label: BC.undo, variant: 'ghost', onPress: () => void work.undo(q.id) }] : [];
      const name = q.title || (q.batch ? workRowCopy.links : C.title);
      if (queueLive(q) || q.state === 'undoing') {
        const done = batchDone(q);
        const turn = q.state === 'running' && done === 0 && queues.slice(0, at).some((o) => o.state === 'running');
        const why = q.state === 'undoing' ? BC.line.removing : q.state === 'waitingNetwork' ? BC.line.waitingWifi : turn ? BC.line.waitingTurn : null;
        const buttons: RowButton[] = [];
        if (q.state !== 'undoing') buttons.push({ label: C.stopAdding, variant: 'secondary', onPress: () => void work.stop(q.id) });
        if (q.usesAccount && q.state !== 'undoing') buttons.push({ label: signInCopy.queueStopAccount, variant: 'ghost', onPress: () => void work.stopAccount(q.id) });
        rows.push({
          key: 'q:' + q.id,
          working: true,
          name,
          line: [workRowCopy.progress(done, q.total), why].filter(Boolean).join(' · '),
          tone: q.state === 'running' && !turn ? 'download' : 'muted',
          progress: q.total > 0 ? done / q.total : 0,
          indeterminate: q.state === 'undoing',
          buttons: [...buttons, ...undo].map((b) => ({ ...b, disabled: off })),
          onPress: () => openQueue(q.id),
        });
        return;
      }
      let line: string;
      const extra: string[] = [];
      if (q.batch) {
        const c = q.counts;
        const failed = (c?.failed ?? 0) + (c?.timeout ?? 0);
        line = BC.summary(c?.added ?? 0, q.total, failed);
        Object.keys(q.stoppedSites ?? {}).forEach((site) => extra.push(BC.siteStopped(site)));
      } else {
        const added = addedCount(q.entries);
        line =
          q.state === 'full'
            ? C.summary.full(added, q.total)
            : q.state === 'stopped'
              ? C.summary.stopped(added, q.total)
              : C.summary.done(added, q.total, retryableEntries(q.entries, q.state).length);
        const need = needAccountCount(q);
        if (need > 0) extra.push(signInCopy.queueNeedAccount(need));
        const stopped = listStoppedLine(q);
        if (stopped) extra.push(stopped);
        if (retryRefused[q.id]) extra.push(signInCopy.queueRetryFailed);
      }
      const buttons: RowButton[] = canTryWithAccount(q)
        ? [{ label: signInCopy.queueTryWithAccount, variant: 'secondary', onPress: () => void work.tryWithAccount(q.id) }]
        : [{ label: C.showDetails, variant: 'secondary', onPress: () => openQueue(q.id) }];
      // Remove would forget the saved batch that Undo needs, so it waits for the window to end.
      if (!canUndo) buttons.push({ label: workRowCopy.remove, variant: 'ghost', onPress: () => void work.dismiss(q.id) });
      rows.push({
        key: 'q:' + q.id,
        working: false,
        name,
        line: [line, ...extra].join('\n'),
        tone: q.state === 'full' ? 'danger' : 'warning',
        progress: null,
        indeterminate: false,
        buttons: [...buttons, ...undo].map((b) => ({ ...b, disabled: off })),
        onPress: () => openQueue(q.id),
      });
    });
    for (const j of jobs) rows.push(jobRow(j, router, work));
    return rows;
  }, [queues, jobs, busy, retryRefused, work, router]);
}

/** The rows the filter pill and the name filter leave, the way they filter transfers. */
export function filterRows(rows: readonly WorkRow[], filter: TransferFilter, query: string): WorkRow[] {
  const q = query.trim().toLowerCase();
  return rows.filter((r) => rowShown(r.working, filter) && (!q || r.name.toLowerCase().includes(q)));
}

function jobFix(j: VideoJob, router: ReturnType<typeof useRouter>): RowButton | null {
  const b = (label: string, onPress: () => void): RowButton => ({ label, onPress, variant: 'secondary' });
  switch (j.action) {
    case 'open_browser':
      return b(quickShareCopy.video.openInBrowser, () => openBrowser(router, { url: j.url }));
    case 'open':
      return b(C.openJob, () => router.push({ pathname: '/download-options', params: { url: j.url } }));
    case 'try_again':
      return b(C.tryAgain, () => router.push({ pathname: '/add-download', params: { url: j.url } }));
    case 'free_space':
      return b(workRowCopy.freeSpace, () => router.push('/free-space'));
    case 'update':
      return b(workRowCopy.update, () => router.push('/settings/updates'));
    case 'choose_videos':
      return b(C.title, () => router.push({ pathname: '/choose-videos', params: { url: j.url } }));
    case 'storage':
      return b(quickShareCopy.video.openStorage, () => router.push('/settings/storage'));
    default:
      return null;
  }
}

function jobRow(j: VideoJob, router: ReturnType<typeof useRouter>, work: VideoWork): WorkRow {
  const name = j.title || j.url;
  if (j.state !== 'failed') {
    // A share that started at once has no card to take it back once its bar is gone: Cancel stops it here.
    return {
      key: 'j:' + j.id,
      working: true,
      name,
      line: j.state === 'reading' ? C.jobReading : j.state === 'adding' ? C.jobAdding : C.jobWaiting,
      tone: 'muted',
      progress: 0,
      indeterminate: true,
      buttons: [{ label: C.cancelJob, variant: 'secondary', onPress: () => void work.cancel(j.id) }],
    };
  }
  const fix = jobFix(j, router);
  const remove: RowButton = { label: workRowCopy.remove, variant: 'ghost', onPress: () => void work.dismiss(j.id) };
  // The line always says what happened; the video's own title is the row's name, so a title that reads like an alert
  // is never mistaken for one from Maglev or the phone. A sign-in code names the problem in its own words.
  let line: string;
  if (isSignInCode(j.code)) {
    const key = j.code === 'SIGN_IN_MISSING' && j.source === 'file' ? 'SIGN_IN_MISSING_FILE' : (j.code as string);
    line = (quickShareCopy.video.errorTitles as Record<string, string | undefined>)[key] ?? C.jobFailedTitle;
  } else if (j.action === 'storage') {
    // A download folder the engine can't write to is not the video's fault: say what to fix instead.
    line = quickShareCopy.video.storageBody;
  } else {
    line = videoSiteErrorMessage(j.code ?? undefined, j, isPostLink(j.url));
  }
  return {
    key: 'j:' + j.id,
    working: false,
    name,
    line,
    tone: isSignInCode(j.code) ? 'warning' : 'danger',
    progress: null,
    indeterminate: false,
    buttons: fix ? [fix, remove] : [remove],
  };
}

/** The rows, stacked with the list's own gap. Nothing when there are none. */
export function WorkRows({ rows }: { rows: WorkRow[] }) {
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  if (rows.length === 0) return null;
  const toneColor: Record<Tone, string> = { muted: colors.textMuted, download: colors.download, warning: colors.warning, danger: colors.danger };
  return (
    <View style={styles.stack}>
      {rows.map((r) => {
        const body = (
          <>
            <Text style={styles.name} numberOfLines={1}>
              {r.name}
            </Text>
            {r.progress !== null ? (
              <View style={styles.bar}>
                <ProgressBar progress={r.progress} indeterminate={r.indeterminate} decorative resetKey={r.key} />
              </View>
            ) : null}
            <Text style={[styles.line, { color: toneColor[r.tone] }]}>{r.line}</Text>
          </>
        );
        return (
          <View key={r.key} style={styles.card} testID="work-row">
            {r.onPress ? (
              <PressableScale onPress={r.onPress} accessibilityRole="button" accessibilityLabel={`${r.name}. ${r.line}`} accessibilityHint={workRowCopy.openHint}>
                {body}
              </PressableScale>
            ) : (
              <View accessible accessibilityLabel={`${r.name}. ${r.line}`}>
                {body}
              </View>
            )}
            <View style={styles.actions}>
              {r.buttons.map((b) => (
                <Button key={b.label} label={b.label} variant={b.variant} disabled={b.disabled} onPress={b.onPress} />
              ))}
            </View>
          </View>
        );
      })}
    </View>
  );
}

const makeStyles = (c: ThemeColors) =>
  StyleSheet.create({
    stack: { gap: spacing.sm, paddingBottom: spacing.sm },
    card: {
      marginHorizontal: spacing.lg,
      backgroundColor: c.surface,
      borderWidth: 1,
      borderColor: c.border,
      borderRadius: radius.lg,
      paddingHorizontal: spacing.lg,
      paddingTop: spacing.md,
      paddingBottom: spacing.sm,
    },
    name: { ...type.mono, fontSize: type.size.md, color: c.text },
    bar: { marginTop: spacing.sm },
    line: { ...type.mono, fontSize: type.size.sm, marginTop: spacing.xs },
    actions: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, marginTop: spacing.xs },
  });
