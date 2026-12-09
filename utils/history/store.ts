/**
 * Browser history logic, over an injected database so tests can use node:sqlite.
 * No React and no native imports here.
 */

export interface HistoryDb {
  exec(sql: string): Promise<void>;
  run(sql: string, params?: (string | number | null)[]): Promise<{ changes: number }>;
  all<T = Record<string, unknown>>(sql: string, params?: (string | number)[]): Promise<T[]>;
}

export type HistoryEntry = {
  url: string;
  title: string;
  host: string;
  firstVisited: number;
  lastVisited: number;
  visits: number;
};

export type HistoryRange = 'hour' | 'today' | 'week' | 'all';
export type RecordResult = 'saved' | 'title' | 'skipped';

/** The slice of BrowserPrefs the store reads. */
export type HistoryPrefs = { saveHistory: boolean; suggestFromHistory: boolean; clearHistoryOnClose: boolean; privateBrowsing?: boolean };

const RETENTION_DAYS = 90;
const MAX_ROWS = 10_000;
const PRUNE_EVERY_SAVES = 50;

const DAY = 86_400_000;
const HOUR = 3_600_000;
/** Stay well under SQLite's variable limit. */
const CHUNK = 400;

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS pages (
    url TEXT PRIMARY KEY,
    title TEXT NOT NULL DEFAULT '',
    host TEXT NOT NULL,
    first_visited INTEGER NOT NULL,
    last_visited INTEGER NOT NULL,
    visits INTEGER NOT NULL DEFAULT 1
  )`,
  'CREATE INDEX IF NOT EXISTS pages_last ON pages(last_visited DESC)',
  'CREATE INDEX IF NOT EXISTS pages_host ON pages(host)',
  // Tabs. Same database, so one open and one wipe.
  `CREATE TABLE IF NOT EXISTS tabs (
    id TEXT PRIMARY KEY,
    url TEXT NOT NULL,
    title TEXT NOT NULL DEFAULT '',
    position INTEGER NOT NULL,
    opener TEXT,
    last_active INTEGER NOT NULL
  )`,
  'CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT)',
  // Tab groups. A saved tab's group is `tabs.group_id` (added below to older databases); private groups are never saved.
  `CREATE TABLE IF NOT EXISTS tab_groups (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL DEFAULT '',
    color TEXT NOT NULL,
    position INTEGER NOT NULL
  )`,
];

/** A saved tab. `url` is '' for a page that isn't http(s). `group` is its group's id, or null. */
export type TabRow = { id: string; url: string; title: string; position: number; opener: string | null; lastActive: number; group: string | null };
/** A saved tab group. */
export type GroupRow = { id: string; name: string; color: string; position: number };


type Row = { url: string; title: string; host: string; first_visited: number; last_visited: number; visits: number };

const toEntry = (r: Row): HistoryEntry => ({
  url: String(r.url),
  title: String(r.title ?? ''),
  host: String(r.host),
  firstVisited: Number(r.first_visited),
  lastVisited: Number(r.last_visited),
  visits: Number(r.visits),
});

/** Lower-case host without port, user info and a leading "www.". */
export function hostOf(host: string): string {
  return host.trim().toLowerCase().replace(/^www\./, '');
}

/** The address without its fragment, and its host, or null when it isn't an http(s) address. */
function parsePage(raw: string): { url: string; host: string } | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  const m = /^https?:\/\/([^/?#\s]*)/i.exec(trimmed);
  if (!m) return null;
  let authority = m[1];
  const at = authority.lastIndexOf('@');
  if (at >= 0) authority = authority.slice(at + 1);
  const host = hostOf(authority.replace(/:\d*$/, '').replace(/^\[|\]$/g, ''));
  if (!host) return null;
  const hash = trimmed.indexOf('#');
  return { url: hash >= 0 ? trimmed.slice(0, hash) : trimmed, host };
}

/** Address as people type it: no scheme, no "www.", no fragment, no trailing slash. Lower case. */
function bare(s: string): string {
  const noHash = s.indexOf('#') >= 0 ? s.slice(0, s.indexOf('#')) : s;
  return noHash.toLowerCase().replace(/^[a-z][a-z0-9+.-]*:\/\//, '').replace(/^www\./, '');
}

const like = (s: string) => `%${s.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

function startOf(range: Exclude<HistoryRange, 'all'>, now: number): number {
  if (range === 'hour') return now - HOUR;
  if (range === 'week') return now - 7 * DAY;
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

export function createHistoryStore(db: HistoryDb, prefs: () => HistoryPrefs) {
  const listeners = new Set<() => void>();
  let version = 0;
  let lastRecorded: string | null = null;
  let saves = 0;
  let initPromise: Promise<void> | null = null;

  /**
   * Every write runs here, one after another. A tab save keeps a transaction open across several awaits on the one
   * connection; a history delete run in between would join that transaction, report success, and come back if the save
   * rolled back or Android closed Maglev before COMMIT.
   */
  let writes: Promise<unknown> = Promise.resolve();
  function serial<T>(fn: () => Promise<T>): Promise<T> {
    const job = writes.then(fn);
    writes = job.catch(() => {});
    return job;
  }

  const notify = () => {
    version++;
    listeners.forEach((l) => l());
  };

  async function prune(now: number = Date.now()): Promise<number> {
    const old = await db.run('DELETE FROM pages WHERE last_visited < ?', [now - RETENTION_DAYS * DAY]);
    const extra = await db.run(
      'DELETE FROM pages WHERE url NOT IN (SELECT url FROM pages ORDER BY last_visited DESC, url DESC LIMIT ?)',
      [MAX_ROWS],
    );
    const n = old.changes + extra.changes;
    if (n > 0) notify();
    return n;
  }

  /** Each statement on its own try: an older database may have no tabs table. */
  async function wipeTabs(): Promise<void> {
    for (const sql of ['DELETE FROM tabs', 'DELETE FROM tab_groups', "DELETE FROM meta WHERE key = 'active_tab'"]) {
      try {
        await db.run(sql);
      } catch {
        // Nothing to wipe.
      }
    }
  }

  function init(now: number = Date.now()): Promise<void> {
    if (!initPromise) {
      initPromise = (async () => {
        for (const sql of SCHEMA) await db.exec(sql);
        // Databases from before tab groups have no group column; their tabs read as in no group.
        const cols = await db.all<{ name: string }>('PRAGMA table_info(tabs)');
        if (!cols.some((c) => c.name === 'group_id')) await db.exec('ALTER TABLE tabs ADD COLUMN group_id TEXT');
        if (prefs().clearHistoryOnClose) {
          await db.run('DELETE FROM pages');
          await wipeTabs();
          notify();
        }
        await prune(now);
      })();
      initPromise.catch(() => {
        initPromise = null;
      });
    }
    return initPromise;
  }

  function recordVisit(input: { url: string; title: string }, now: number = Date.now()): Promise<RecordResult> {
    return serial(() => writeVisit(input, now));
  }

  async function writeVisit(input: { url: string; title: string }, now: number): Promise<RecordResult> {
    if (!prefs().saveHistory || prefs().privateBrowsing) return 'skipped'; // private browsing writes nothing
    const page = parsePage(input.url);
    if (!page) return 'skipped';
    await init(now);
    const title = (input.title ?? '').trim();
    if (page.url === lastRecorded) {
      if (title) {
        const r = await db.run('UPDATE pages SET title = ? WHERE url = ? AND title <> ?', [title, page.url, title]);
        if (r.changes > 0) notify();
      }
      return 'title';
    }
    await db.run(
      `INSERT INTO pages (url, title, host, first_visited, last_visited, visits) VALUES (?, ?, ?, ?, ?, 1)
       ON CONFLICT(url) DO UPDATE SET
         last_visited = excluded.last_visited,
         visits = visits + 1,
         title = CASE WHEN excluded.title <> '' THEN excluded.title ELSE title END,
         host = excluded.host`,
      [page.url, title, page.host, now, now],
    );
    lastRecorded = page.url;
    notify();
    saves++;
    if (saves % PRUNE_EVERY_SAVES === 0) await prune(now);
    return 'saved';
  }

  /** `before` pages backwards: a last-visit time, or the last entry of the previous page (exact, ties included). */
  async function list(opts: { query?: string; limit?: number; before?: number | HistoryEntry } = {}): Promise<HistoryEntry[]> {
    await init();
    const limit = Math.max(1, Math.min(Math.floor(opts.limit ?? 100), 1000));
    const where: string[] = [];
    const params: (string | number)[] = [];
    const q = (opts.query ?? '').trim().toLowerCase();
    if (q) {
      where.push("(lower(url) LIKE ? ESCAPE '\\' OR lower(title) LIKE ? ESCAPE '\\')");
      params.push(like(q), like(q));
    }
    const b = opts.before;
    if (typeof b === 'number') {
      where.push('last_visited < ?');
      params.push(b);
    } else if (b) {
      where.push('(last_visited < ? OR (last_visited = ? AND url < ?))');
      params.push(b.lastVisited, b.lastVisited, b.url);
    }
    const rows = await db.all<Row>(
      `SELECT * FROM pages ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY last_visited DESC, url DESC LIMIT ?`,
      [...params, limit],
    );
    return rows.map(toEntry);
  }

  async function suggest(text: string, limit = 6): Promise<HistoryEntry[]> {
    if (!prefs().suggestFromHistory || prefs().privateBrowsing) return []; // old history stays hidden while private
    const typed = bare(text.trim());
    if (typed.length < 1) return [];
    await init();
    const rows = (
      await db.all<Row>(
        "SELECT * FROM pages WHERE lower(url) LIKE ? ESCAPE '\\' OR lower(title) LIKE ? ESCAPE '\\'",
        [like(typed), like(typed)],
      )
    ).map(toEntry);
    const exact = typed.replace(/\/$/, '');
    const hits = rows.filter((e) => {
      const addr = bare(e.url);
      if (addr.replace(/\/$/, '') === exact) return false;
      return addr.includes(typed) || e.title.toLowerCase().includes(typed);
    });
    const starts = (e: HistoryEntry) => (e.host.startsWith(typed) ? 0 : 1);
    hits.sort((a, b) => starts(a) - starts(b) || b.visits - a.visits || b.lastVisited - a.lastVisited);
    return hits.slice(0, Math.max(0, limit));
  }

  async function removeWhere(sql: string, params: (string | number)[]): Promise<HistoryEntry[]> {
    const rows = (await db.all<Row>(`SELECT * FROM pages WHERE ${sql}`, params)).map(toEntry);
    if (rows.length) {
      await db.run(`DELETE FROM pages WHERE ${sql}`, params);
      notify();
    }
    return rows;
  }

  const removePages = (urls: string[]): Promise<HistoryEntry[]> => serial(() => removePagesNow(urls));

  async function removePagesNow(urls: string[]): Promise<HistoryEntry[]> {
    await init();
    const removed: HistoryEntry[] = [];
    const unique = [...new Set(urls)];
    for (let i = 0; i < unique.length; i += CHUNK) {
      const part = unique.slice(i, i + CHUNK);
      removed.push(...(await removeWhere(`url IN (${part.map(() => '?').join(',')})`, part)));
    }
    return removed;
  }

  function removeHost(host: string): Promise<HistoryEntry[]> {
    return serial(async () => {
      await init();
      return removeWhere('host = ?', [hostOf(host)]);
    });
  }

  const restorePages = (rows: HistoryEntry[]): Promise<void> => serial(() => restorePagesNow(rows));

  async function restorePagesNow(rows: HistoryEntry[]): Promise<void> {
    await init();
    for (const r of rows) {
      await db.run('INSERT OR REPLACE INTO pages (url, title, host, first_visited, last_visited, visits) VALUES (?, ?, ?, ?, ?, ?)', [
        r.url,
        r.title,
        r.host,
        r.firstVisited,
        r.lastVisited,
        r.visits,
      ]);
    }
    if (rows.length) notify();
  }

  function clearRange(range: HistoryRange, now: number = Date.now()): Promise<number> {
    return serial(async () => {
      await init(now);
      const r = range === 'all' ? await db.run('DELETE FROM pages') : await db.run('DELETE FROM pages WHERE last_visited >= ?', [startOf(range, now)]);
      if (r.changes > 0) notify();
      return r.changes;
    });
  }

  let tabsBroken = false;
  let tabFailures = 0;
  /** One failed save may be a passing hiccup (locked database, low memory), so the first is retried by the next save; a second in a row stops saving for the session. */
  function tabsFailed(): false {
    tabFailures += 1;
    if (tabFailures >= 2 && !tabsBroken) {
      tabsBroken = true;
      console.warn('Saving tabs failed twice in a row; tabs stay in memory for this session.');
    }
    return false;
  }

  /**
   * Replaces the saved tabs and groups (upsert each row, then delete the rest, then the active id), all in one
   * transaction: Android may close Maglev between two statements, and the disk must never hold a tab whose group is
   * missing or a group with no tab. Saves run one after another. Returns false when it couldn't save; after two failures in a row
   * saving is a no-op for the session.
   */
  function saveTabs(rows: TabRow[], activeId: string | null, groups: GroupRow[] = []): Promise<boolean> {
    return serial(async () => {
      if (tabsBroken) return false;
      // With "Save history" off tabs stay in memory.
      if (!prefs().saveHistory || prefs().privateBrowsing) return false; // private: tabs stay in memory
      try {
        await init();
      } catch {
        return tabsFailed();
      }
      // Only groups that hold a saved tab, and only references to saved groups, so what is on disk is whole.
      const used = new Set(rows.map((r) => r.group).filter((g): g is string => !!g));
      const keep = groups.filter((g) => used.has(g.id));
      const known = new Set(keep.map((g) => g.id));
      try {
        await db.exec('BEGIN');
      } catch {
        return tabsFailed();
      }
      try {
        for (const g of keep) {
          await db.run('INSERT OR REPLACE INTO tab_groups (id, name, color, position) VALUES (?, ?, ?, ?)', [g.id, g.name, g.color, g.position]);
        }
        for (const r of rows) {
          await db.run('INSERT OR REPLACE INTO tabs (id, url, title, position, opener, last_active, group_id) VALUES (?, ?, ?, ?, ?, ?, ?)', [
            r.id,
            r.url,
            r.title,
            r.position,
            r.opener,
            r.lastActive,
            r.group && known.has(r.group) ? r.group : null,
          ]);
        }
        const ids = rows.map((r) => r.id);
        if (ids.length) await db.run(`DELETE FROM tabs WHERE id NOT IN (${ids.map(() => '?').join(',')})`, ids);
        else await db.run('DELETE FROM tabs');
        const gids = keep.map((g) => g.id);
        if (gids.length) await db.run(`DELETE FROM tab_groups WHERE id NOT IN (${gids.map(() => '?').join(',')})`, gids);
        else await db.run('DELETE FROM tab_groups');
        if (activeId) await db.run("INSERT OR REPLACE INTO meta (key, value) VALUES ('active_tab', ?)", [activeId]);
        else await db.run("DELETE FROM meta WHERE key = 'active_tab'");
        await db.exec('COMMIT');
        tabFailures = 0;
        return true;
      } catch {
        try {
          await db.exec('ROLLBACK');
        } catch {
          // Nothing to roll back.
        }
        return tabsFailed();
      }
    });
  }

  /** Deletes every saved tab and the active id (after "Save history" turns off). Runs after pending saves. Never throws. */
  function deleteTabs(): Promise<void> {
    return serial(async () => {
      try {
        await init();
      } catch {
        return;
      }
      await wipeTabs();
    });
  }

  /**
   * The saved tabs in position order, and the saved groups. A missing table or any error gives an empty result; a
   * missing groups table gives no groups. Never throws. Bad rows are repaired by restoreTabs in utils/browser/tabs.ts.
   */
  async function loadTabs(): Promise<{ tabs: TabRow[]; activeId: string | null; groups: GroupRow[] }> {
    try {
      await init().catch(() => {});
      const rows = await db.all<{ id: string; url: string; title: string; position: number; opener: string | null; last_active: number; group_id?: string | null }>(
        'SELECT * FROM tabs ORDER BY position ASC',
      );
      const meta = await db.all<{ value: string }>("SELECT value FROM meta WHERE key = 'active_tab'");
      let groups: GroupRow[] = [];
      try {
        const g = await db.all<{ id: string; name: string; color: string; position: number }>('SELECT * FROM tab_groups ORDER BY position ASC');
        groups = g.map((r) => ({ id: String(r.id), name: String(r.name ?? ''), color: String(r.color ?? ''), position: Number(r.position) }));
      } catch {
        // An older database: no groups.
      }
      return {
        tabs: rows.map((r) => ({
          id: String(r.id),
          url: String(r.url ?? ''),
          title: String(r.title ?? ''),
          position: Number(r.position),
          opener: r.opener == null ? null : String(r.opener),
          lastActive: Number(r.last_active),
          group: r.group_id == null ? null : String(r.group_id),
        })),
        activeId: meta[0]?.value != null ? String(meta[0].value) : null,
        groups,
      };
    } catch {
      return { tabs: [], activeId: null, groups: [] };
    }
  }

  return {
    init,
    saveTabs,
    loadTabs,
    deleteTabs,
    prune: (now?: number): Promise<number> => serial(() => prune(now)),
    recordVisit,
    list,
    suggest,
    removePages,
    removeHost,
    restorePages,
    clearRange,
    subscribe(fn: () => void): () => void {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    version: () => version,
  };
}

export type HistoryStore = ReturnType<typeof createHistoryStore>;
