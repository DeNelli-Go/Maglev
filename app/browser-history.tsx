import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ScrollView, SectionList, StyleSheet, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useTheme } from '../context/ThemeContext';
import { useMaglevEngine } from '../context/EngineContext';
import { ThemeColors, spacing, type } from '../constants/theme';
import { haptic } from '../constants/haptics';
import { empty, historyCopy, notices } from '../constants/copy';
import { Chip, EmptyBlock, IconButton, ListRow, PressableScale, Screen, Sheet, TextField } from '../components/ui';
import { PixelIcon } from '../components/PixelIcon';
import { ClearHistorySheet } from '../components/browser/ClearHistorySheet';
import { useBrowserPrefs } from '../utils/prefs/browser';
import {
  initHistory,
  listHistory,
  removeHost,
  removePages,
  restorePages,
  useHistoryVersion,
  type HistoryEntry,
} from '../utils/history';
import { openBrowser } from '../utils/browser/openBrowser';

/** Rows asked for at a time. */
const PAGE = 100;
/** How long Undo stays after a removal. */
const UNDO_MS = 5000;
const SEARCH_DEBOUNCE_MS = 200;

/** Loading, then Ready (Empty, List, NoResults) or Failed. Paging and removing happen inside Ready. */
type Status = 'loading' | 'ready' | 'failed';

/** One day of history. `data` is empty while the day is collapsed, so the header stays and the rows go. */
type DaySection = { key: string; day: number; title: string; count: number; more: boolean; data: HistoryEntry[] };

type RangeId = 'today' | 'yesterday' | 'week' | 'month' | 'older';
const RANGES: RangeId[] = ['today', 'yesterday', 'week', 'month', 'older'];

const startOfDay = (ms: number) => {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
};

/** Calendar arithmetic, not 24 h steps, so a daylight-saving change never moves a day. */
const daysBefore = (ms: number, n: number) => {
  const d = new Date(startOfDay(ms));
  d.setDate(d.getDate() - n);
  return d.getTime();
};

/** Window for a chip: `from` is inclusive, `to` is exclusive; a missing side is open. */
function rangeBounds(range: RangeId | null, now: number): { from?: number; to?: number } {
  if (!range) return {};
  const today = startOfDay(now);
  const d = new Date(now);
  const month = new Date(d.getFullYear(), d.getMonth(), 1).getTime();
  const week = daysBefore(now, 6);
  switch (range) {
    case 'today':
      return { from: today };
    case 'yesterday':
      return { from: daysBefore(now, 1), to: today };
    case 'week':
      return { from: week };
    case 'month':
      return { from: month };
    // Older than both "Last 7 days" and "This month", so it never repeats what those chips show.
    case 'older':
      return { to: Math.min(month, week) };
  }
}

/** Mon 7 Dec, in the device language; the year is added only when it is not this year. */
function dateLabel(ms: number, now: number): string {
  const d = new Date(ms);
  try {
    return d.toLocaleDateString(undefined, {
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      ...(d.getFullYear() !== new Date(now).getFullYear() ? { year: 'numeric' as const } : null),
    });
  } catch {
    return d.toDateString();
  }
}

/** Every day gets the full date; Today and Yesterday keep their name in front of it. */
function dayLabel(day: number, now: number): string {
  const date = dateLabel(day, now);
  const today = startOfDay(now);
  if (day === today) return historyCopy.todayDate(date);
  if (day === daysBefore(now, 1)) return historyCopy.yesterdayDate(date);
  return date;
}

function timeLabel(ms: number): string {
  try {
    return new Date(ms).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  } catch {
    return new Date(ms).toTimeString().slice(0, 5);
  }
}

/** Rows arrive newest first, so a day is a run of neighbours. */
function group(rows: HistoryEntry[], now: number, collapsed: ReadonlySet<number>, more: boolean): DaySection[] {
  const out: DaySection[] = [];
  for (const entry of rows) {
    const day = startOfDay(entry.lastVisited);
    let sec = out[out.length - 1];
    if (!sec || sec.day !== day) {
      sec = { key: `d:${day}`, day, title: dayLabel(day, now), count: 0, more: false, data: [] };
      out.push(sec);
    }
    sec.count++;
    if (!collapsed.has(day)) sec.data.push(entry);
  }
  // The last day may continue on the next page, so its count is shown as "at least".
  if (more && out.length > 0) out[out.length - 1].more = true;
  return out;
}

export default function BrowserHistoryScreen() {
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const router = useRouter();
  const { showNotice } = useMaglevEngine();
  const [prefs] = useBrowserPrefs();
  const version = useHistoryVersion();

  const [status, setStatus] = useState<Status>('loading');
  const [rows, setRows] = useState<HistoryEntry[]>([]);
  const [more, setMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [text, setText] = useState('');
  const [query, setQuery] = useState('');
  const [menuFor, setMenuFor] = useState<HistoryEntry | null>(null);
  const [clearOpen, setClearOpen] = useState(false);
  const [range, setRange] = useState<RangeId | null>(null);
  const [collapsed, setCollapsed] = useState<ReadonlySet<number>>(() => new Set());

  const rowsRef = useRef<HistoryEntry[]>([]);
  rowsRef.current = rows;
  const seq = useRef(0);
  // The window the list was loaded with, so paging keeps the same lower edge.
  // Set only when a first page is installed, and cleared the moment a new query starts, so a page request
  // can only extend the list that loaded it: never one from another chip or search.
  const pagedRef = useRef<{ seq: number; from?: number; to?: number } | null>(null);

  // Search: the list follows the text after a short pause.
  useEffect(() => {
    const t = setTimeout(() => setQuery(text.trim()), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [text]);

  // Loading and List. Runs again for a new search, a store write (a removal, Undo, a clear) and Retry.
  // initHistory is idempotent; on a cold start it finishes the wipe or prune first, so the screen stays on Loading.
  const [attempt, setAttempt] = useState(0);
  const first = useRef(true);
  const prevQuery = useRef('');
  const prevRange = useRef<RangeId | null>(null);
  useEffect(() => {
    const mine = ++seq.current;
    // A new search or a first load asks for one page; a store write keeps what is already listed.
    const fresh = first.current || prevQuery.current !== query || prevRange.current !== range;
    prevQuery.current = query;
    prevRange.current = range;
    // A chip is a window on the same store: rows newer than `to` are skipped by the query, rows older than `from` end the paging.
    const { from, to } = rangeBounds(range, Date.now());
    pagedRef.current = null;
    const keep = fresh ? PAGE : Math.max(PAGE, rowsRef.current.length);
    if (first.current) setStatus('loading');
    (async () => {
      try {
        await initHistory();
        const r = await listHistory({ query: query || undefined, limit: keep, before: to });
        if (mine !== seq.current) return;
        first.current = false;
        pagedRef.current = { seq: mine, from, to };
        setRows(from == null ? r : r.filter((x) => x.lastVisited >= from));
        setMore(r.length >= keep && (from == null || r[r.length - 1].lastVisited >= from));
        setStatus('ready');
      } catch {
        if (mine !== seq.current) return;
        first.current = true;
        setStatus('failed');
      }
    })();
  }, [query, range, version, attempt]);

  const loadMore = useCallback(async () => {
    const last = rowsRef.current[rowsRef.current.length - 1];
    const paged = pagedRef.current;
    if (!last || !more || loadingMore || status !== 'ready' || !paged || paged.seq !== seq.current) return;
    setLoadingMore(true);
    try {
      const r = await listHistory({ query: query || undefined, limit: PAGE, before: last.lastVisited });
      if (paged.seq !== seq.current || pagedRef.current !== paged) return;
      const seen = new Set(rowsRef.current.map((x) => x.url));
      const { from, to } = paged;
      const inRange = (x: HistoryEntry) => (from == null || x.lastVisited >= from) && (to == null || x.lastVisited <= to);
      setRows((prev) => [...prev, ...r.filter((x) => !seen.has(x.url) && inRange(x))]);
      setMore(r.length >= PAGE && (from == null || r[r.length - 1].lastVisited >= from));
    } catch {
      setMore(false);
    } finally {
      setLoadingMore(false);
    }
  }, [more, loadingMore, status, query]);

  const open = useCallback(
    (url: string) => {
      haptic('tap');
      openBrowser(router, { url }, 'dismissTo');
    },
    [router],
  );

  // Removing: the rows go at once; Undo for 5 seconds puts them back exactly.
  const offerUndo = useCallback(
    (message: string, removed: HistoryEntry[]) => {
      if (removed.length === 0) return;
      showNotice(
        {
          message,
          actionLabel: 'Undo',
          onAction: () => {
            restorePages(removed).catch(() => showNotice({ message: notices.browser.historyRestoreFailed }, 3000));
          },
        },
        UNDO_MS,
      );
    },
    [showNotice],
  );

  const removeOne = useCallback(
    async (entry: HistoryEntry) => {
      setMenuFor(null);
      try {
        const removed = await removePages([entry.url]);
        haptic('done');
        offerUndo(notices.browser.historyRemoved, removed);
      } catch {
        haptic('fail');
        showNotice({ message: notices.browser.historyRemoveFailed }, 3000);
      }
    },
    [offerUndo, showNotice],
  );

  const removeAllFrom = useCallback(
    async (entry: HistoryEntry) => {
      setMenuFor(null);
      try {
        const removed = await removeHost(entry.host);
        haptic('done');
        offerUndo(notices.browser.historyHostRemoved(removed.length, entry.host), removed);
      } catch {
        haptic('fail');
        showNotice({ message: notices.browser.historyRemoveFailed }, 3000);
      }
    },
    [offerUndo, showNotice],
  );

  const sections = useMemo(() => group(rows, Date.now(), collapsed, more), [rows, collapsed, more]);

  const toggleDay = useCallback((day: number) => {
    haptic('select');
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (!next.delete(day)) next.add(day);
      return next;
    });
  }, []);
  const searching = query !== '';

  const body = () => {
    if (status === 'loading') return <View style={styles.fill} accessibilityLiveRegion="polite" />;
    if (status === 'failed') {
      return (
        <EmptyBlock
          icon="warning"
          error
          title={empty.browser.historyFailed.title}
          body={empty.browser.historyFailed.body}
          primary={{
            label: historyCopy.retry,
            onPress: () => {
              haptic('tap');
              setStatus('loading');
              setAttempt((a) => a + 1);
            },
          }}
        />
      );
    }
    if (rows.length === 0) {
      const e = searching
        ? empty.browser.historyNoResults
        : range
          ? empty.browser.historyNoneInRange
          : prefs.saveHistory
            ? empty.browser.historyEmpty
            : empty.browser.historyOff;
      return <EmptyBlock icon="clock" title={e.title} body={e.body} />;
    }
    return (
      <SectionList
        sections={sections}
        keyExtractor={(i) => i.url}
        stickySectionHeadersEnabled
        keyboardShouldPersistTaps="handled"
        initialNumToRender={20}
        windowSize={7}
        onEndReached={() => void loadMore()}
        onEndReachedThreshold={0.5}
        ListFooterComponent={loadingMore ? <Text style={styles.more}>{historyCopy.loadMore}</Text> : undefined}
        renderSectionHeader={({ section }) => {
          const isCollapsed = collapsed.has(section.day);
          const count = historyCopy.pageCount(section.count, section.more);
          return (
            <PressableScale
              onPress={() => toggleDay(section.day)}
              accessibilityRole="button"
              accessibilityLabel={`${section.title}, ${count}`}
              accessibilityState={{ expanded: !isCollapsed }}
              accessibilityHint={isCollapsed ? historyCopy.expandHint : historyCopy.collapseHint}
              style={styles.header}
            >
              <Text style={styles.headerTitle} numberOfLines={1}>
                {section.title}
              </Text>
              <Text style={styles.headerCount}>{count}</Text>
              <PixelIcon name={isCollapsed ? 'chevron-right' : 'chevron-down'} size={16} color={colors.textFaint} />
            </PressableScale>
          );
        }}
        renderItem={({ item }) => (
          <View style={styles.row}>
            <PressableScale
              onPress={() => open(item.url)}
              accessibilityRole="button"
              accessibilityLabel={`${item.title || item.host}, ${item.host}, ${timeLabel(item.lastVisited)}`}
              style={styles.rowMain}
            >
              <Text style={styles.title} numberOfLines={1}>
                {item.title || item.host}
              </Text>
              <Text style={styles.meta} numberOfLines={1}>
                {item.host} · {timeLabel(item.lastVisited)}
              </Text>
            </PressableScale>
            <IconButton
              icon="more"
              accessibilityLabel={historyCopy.rowMenuLabel(item.title || item.host)}
              onPress={() => setMenuFor(item)}
            />
          </View>
        )}
      />
    );
  };

  return (
    <Screen
      title={historyCopy.title}
      onBack={() => (router.canGoBack() ? router.back() : router.replace('/'))}
      edges={['top', 'left', 'right', 'bottom']}
      actions={
        <IconButton
          icon="trash"
          accessibilityLabel={historyCopy.clearLabel}
          disabled={status !== 'ready'}
          onPress={() => {
            haptic('warn');
            setClearOpen(true);
          }}
        />
      }
    >
      <View style={styles.search}>
        <TextField
          leadingIcon="search"
          clearable
          clearLabel="Clear search"
          value={text}
          onChangeText={setText}
          placeholder={historyCopy.searchPlaceholder}
          autoCapitalize="none"
          autoCorrect={false}
          spellCheck={false}
          returnKeyType="search"
          accessibilityLabel={historyCopy.searchLabel}
        />
      </View>
      {status === 'ready' && (rows.length > 0 || range) ? (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
          style={styles.chipsScroll}
          contentContainerStyle={styles.chips}
          accessibilityLabel={historyCopy.rangesLabel}
        >
          {RANGES.map((r) => (
            <Chip
              key={r}
              label={historyCopy.ranges[r]}
              selected={range === r}
              onPress={() => setRange((cur) => (cur === r ? null : r))}
            />
          ))}
        </ScrollView>
      ) : null}
      <View style={styles.fill}>{body()}</View>

      <Sheet
        visible={menuFor != null}
        onClose={() => setMenuFor(null)}
        title={menuFor ? menuFor.title || menuFor.host : historyCopy.title}
        subtitle={menuFor?.host}
      >
        <ListRow icon="trash" title={historyCopy.remove} onPress={() => menuFor && void removeOne(menuFor)} />
        <ListRow
          icon="trash"
          title={historyCopy.removeHost(menuFor?.host ?? '')}
          destructive
          onPress={() => menuFor && void removeAllFrom(menuFor)}
        />
      </Sheet>
      <ClearHistorySheet visible={clearOpen} mode="range" onClose={() => setClearOpen(false)} />
    </Screen>
  );
}

const makeStyles = (c: ThemeColors) =>
  StyleSheet.create({
    fill: { flex: 1 },
    search: { marginHorizontal: spacing.lg, marginBottom: spacing.sm },
    chipsScroll: { flexGrow: 0, marginBottom: spacing.xs },
    chips: { paddingHorizontal: spacing.lg, gap: spacing.sm },
    // Opaque, so rows scrolling underneath never show through the pinned header.
    header: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, minHeight: 44, paddingHorizontal: spacing.lg, backgroundColor: c.bg },
    headerTitle: { ...type.heading, fontSize: type.size.md, color: c.textMuted, flex: 1, minWidth: 0 },
    headerCount: { ...type.mono, fontSize: type.size.sm, color: c.textFaint },
    row: { flexDirection: 'row', alignItems: 'center', paddingLeft: spacing.lg, paddingRight: spacing.xs },
    rowMain: { flex: 1, minHeight: 56, justifyContent: 'center', minWidth: 0 },
    title: { ...type.body, fontSize: type.size.md, color: c.text },
    meta: { ...type.mono, fontSize: type.size.sm, color: c.textMuted },
    more: { ...type.mono, fontSize: type.size.sm, color: c.textMuted, textAlign: 'center', padding: spacing.lg },
  });
