/**
 * One round of moving old days of `response_usage` to the archive (response-archive.ts), at the end of a usage pass, so no
 * import writes while it runs. A day goes in four steps, each safe to be cut off at:
 *
 *  1. copy: its rows are added to the archive;
 *  2. read back: from the file, on a connection of its own, every column of every row against usage.sqlite, then the
 *     day's totals against the sums the Usage & Costs page shows;
 *  3. move: one commit says the archive's rows count from now on (usage_archived_days). Nothing is removed yet;
 *  4. remove, a day later: the originals go, after the day's rows were counted in the archive again. The day between
 *     lets a backup take the archive while usage.sqlite still holds the same rows.
 *
 * A day whose totals differ stays where it is, with an error in the log. Both checks run again before every later round.
 */
import { setImmediate } from 'node:timers/promises';
import Database from '../../lib/sqlite.js';
import { readOffThread } from '../../lib/sqlite-read-worker.js';
import { log } from '../../logging/index.js';
import { packDay, RESPONSE_COLUMNS, type ArchivedDay, type ResponseRow } from './response-archive.js';
import type { ResponseUsageStore } from './response-store.js';

/** A response's own row stays in usage.sqlite this long; the page's sums never go. */
export const ARCHIVE_AFTER_DAYS = 90;
/** How long the originals of a moved day stay beside their copy. */
const REMOVE_AFTER_MS = 24 * 3_600_000;
const ROUND_EVERY_MS = 24 * 3_600_000;
/** How much a round moves: a busy day is 45,000 rows. */
const ROUND_ROWS = 150_000;
/** How many days may ever be archived. The first release moves only the oldest few, to see the page's numbers hold on real data. */
export const ARCHIVE_DAYS_LIMIT = 3;
const ROUND_AT = 'archive_round_at';
const PAGE = 100;

export interface ArchiveRoundOpts { now?: number; daysLimit?: number; rows?: number; afterDays?: number; removeAfterMs?: number; force?: boolean }
export interface ArchiveRound { moved: { date: string; rows: number }[]; removed: string[]; refused: { date: string; why: string }[] }

export async function archiveOldResponses(store: ResponseUsageStore, opts: ArchiveRoundOpts = {}): Promise<ArchiveRound | null> {
  const { archive, rollup, database: db } = store;
  const now = opts.now ?? Date.now();
  if (!archive.file || !rollup.isReady()) return null;
  if (!opts.force && now - Number(rollup.note(ROUND_AT) ?? 0) < ROUND_EVERY_MS) return null;
  const round: ArchiveRound = { moved: [], removed: [], refused: [] };
  const found = archive.unknownDays();
  if (found.length) {
    await takeInDays(store, found);
    log.usage.warn('usage archive: days usage.sqlite had lost are counted again', { days: found.map(d => d.date) });
    return round; // the sums are built again first, from both files
  }
  archive.listDays();
  const days = archive.days();
  const bad = await badDays(store, [...days.values()]);
  if (bad.length) {
    round.refused = bad;
    log.usage.error('usage archive: days that no longer add up; nothing is moved or removed', { days: bad });
    // Sums of an archived day went (a build from before the archive ran again): they are built from both files.
    if (bad.every(d => d.why === 'sums')) rollup.redoSums();
    return round;
  }
  for (const day of days.values()) {
    if (day.upto && now - day.at >= (opts.removeAfterMs ?? REMOVE_AFTER_MS)) { await removeOriginals(store, day); round.removed.push(day.date); }
  }
  const before = store.dayOf(now - (opts.afterDays ?? ARCHIVE_AFTER_DAYS) * 86_400_000);
  const next = db.prepare('SELECT MIN(date) date FROM response_usage WHERE date > ?');
  let left = opts.rows ?? ROUND_ROWS, count = days.size;
  for (let date = (next.get('') as { date: string | null }).date; date && date < before && left > 0 && count < (opts.daysLimit ?? ARCHIVE_DAYS_LIMIT); date = (next.get(date) as { date: string | null }).date) {
    if (days.has(date) || packDay(date) === null) continue;
    const result = await moveDay(store, date, now);
    left -= result.rows;
    if (result.why) round.refused.push({ date, why: result.why });
    else { round.moved.push({ date, rows: result.rows }); count++; }
  }
  rollup.setNote(ROUND_AT, String(now));
  if (round.refused.length) log.usage.error('usage archive: days left where they are', { days: round.refused });
  if (round.moved.length || round.removed.length) log.usage.info('usage archive round', { ...round });
  return round;
}

/** Archived days whose rows are not all in the archive ('rows'), or whose sums count fewer responses than they hold ('sums'). */
async function badDays(store: ResponseUsageStore, days: ArchivedDay[]): Promise<{ date: string; why: string }[]> {
  if (!days.length) return [];
  const archive = store.archive.open();
  if (!archive) return days.map(d => ({ date: d.date, why: 'the archive cannot be read' }));
  const counts = await readOffThread(archive, days.map(d => ({ sql: 'SELECT COUNT(*) n FROM archived_response WHERE n > ? AND n <= ? AND day = ?', args: [d.first_n - 1, d.last_n, packDay(d.date)] })));
  const [sums] = await readOffThread(store.database, [{ sql: "SELECT date, SUM(calls) n FROM usage_rollup WHERE engine = 'claude' AND date <= ? GROUP BY date", args: [days.at(-1)!.date] }]);
  const calls = new Map((sums as { date: string; n: number }[]).map(r => [r.date, r.n]));
  return days.flatMap((d, i) => (counts[i]![0] as { n: number }).n !== d.rows ? [{ date: d.date, why: 'rows' }] : (calls.get(d.date) ?? 0) < d.rows ? [{ date: d.date, why: 'sums' }] : []);
}

/** usage.sqlite counts these archived days again: what it still holds of their rows goes, and the sums are built from both files. */
async function takeInDays(store: ResponseUsageStore, found: Omit<ArchivedDay, 'upto'>[]): Promise<void> {
  const { archive, database: db } = store;
  const read = db.prepare(`SELECT rowid, host, model, response_id responseId, session_id sessionId, date FROM response_usage WHERE date = ? AND rowid > ? ORDER BY rowid LIMIT ${PAGE}`);
  const drop = db.prepare('DELETE FROM response_usage WHERE rowid = ?');
  const last = Math.max(...found.map(d => d.last_n));
  type Row = { rowid: number; host: string; model: string; responseId: string; sessionId: string; date: string };
  for (const { date } of found) {
    for (let page = read.all(date, 0) as Row[]; page.length; page = read.all(date, page.at(-1)!.rowid) as Row[]) {
      const both = page.filter(r => archive.has(r, last));
      db.transaction(() => { for (const r of both) drop.run(r.rowid); })();
      await setImmediate();
    }
  }
  const put = db.prepare('INSERT INTO usage_archived_days (date, rows, first_n, last_n, upto, at) VALUES (?,?,?,?,0,?)');
  db.transaction(() => {
    for (const d of found) put.run(d.date, d.rows, d.first_n, d.last_n, d.at);
    store.rollup.redoSums();
  })();
}

async function removeOriginals(store: ResponseUsageStore, day: ArchivedDay): Promise<void> {
  const drop = store.database.prepare('DELETE FROM response_usage WHERE rowid IN (SELECT rowid FROM response_usage WHERE date = ? AND rowid <= ? LIMIT ?)');
  while (drop.run(day.date, day.upto, PAGE).changes > 0) await setImmediate();
  // From here a rowid may be given again: every row of the day still there is one that came later.
  store.database.prepare('UPDATE usage_archived_days SET upto = 0 WHERE date = ?').run(day.date);
}

async function moveDay(store: ResponseUsageStore, date: string, now: number): Promise<{ rows: number; why?: string }> {
  const { archive, database: db } = store;
  archive.open(true);
  while (archive.dropUncounted(PAGE) > 0) await setImmediate(); // what a copy cut short left
  const read = db.prepare(`SELECT rowid, ${RESPONSE_COLUMNS.join(', ')} FROM response_usage WHERE date = ? AND rowid > ? ORDER BY rowid LIMIT ${PAGE}`);
  const pageAfter = (at: number) => read.all(date, at) as (ResponseRow & { rowid: number })[];
  const contexts = new Map<string, number>();
  let rows = 0, upto = 0, last = 0;
  for (let page = pageAfter(0); page.length; page = pageAfter(upto)) {
    last = archive.append(page, contexts);
    upto = page.at(-1)!.rowid;
    rows += page.length;
    await setImmediate();
  }
  const first = last - rows + 1;

  const totals = { calls: 0, input: 0, output: 0, read: 0, write: 0 };
  const back = new Database(archive.file!, { readonly: true });
  try {
    let seen = 0;
    for (let at = 0, n = first - 1; at < upto;) {
      const page = pageAfter(at), copy = archive.page(n, page.length, last, back)!;
      for (const [i, row] of page.entries()) {
        const other = copy.rows[i];
        const differs = other ? RESPONSE_COLUMNS.find(c => row[c] !== other[c]) : 'row';
        if (differs) return { rows, why: `the copy differs in ${differs}` };
        totals.calls++; totals.input += other!.input_tokens ?? 0; totals.output += other!.output_tokens ?? 0; totals.read += other!.cache_read_tokens ?? 0;
        totals.write += Math.max(other!.cache_creation_tokens ?? 0, (other!.cache_write_5m ?? 0) + (other!.cache_write_1h ?? 0));
      }
      if (!page.length) break;
      at = page.at(-1)!.rowid; n = copy.last; seen += page.length;
      await setImmediate();
    }
    if (seen !== rows) return { rows, why: `${rows} rows copied, ${seen} read back` };
  } finally { back.close(); }
  const shown = db.prepare(`SELECT SUM(calls) calls, SUM(input) input, SUM(output) output, SUM(cache_read) read, SUM(cache_w5m + cache_w1h) write
    FROM usage_rollup WHERE engine = 'claude' AND date = ?`).get(date) as typeof totals;
  const off = (Object.keys(totals) as (keyof typeof totals)[]).find(k => totals[k] !== shown[k]);
  if (off) return { rows, why: `the day's ${off} are ${totals[off]} by its rows and ${shown[off]} on the page` };

  db.transaction(() => {
    db.prepare('INSERT INTO usage_archived_days (date, rows, first_n, last_n, upto, at) VALUES (?,?,?,?,?,?)').run(date, rows, first, last, upto, now);
    store.rollup.markArchiveCounted();
  })();
  archive.listDays();
  return { rows };
}
