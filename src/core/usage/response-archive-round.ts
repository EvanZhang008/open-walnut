/**
 * Moving old rows of `response_usage` to the archive (response-archive.ts). Both parts run inside a usage pass, so no
 * import writes while they do.
 *
 * `archiveOldResponses`, once a day at a pass's end, takes the oldest rows through two steps a day apart:
 *  1. copy: they are added to the archive, where they count for nothing yet;
 *  2. move, a day later: every copy is read back from the file on a connection of its own and compared with its original
 *     column by column, each day's totals are compared with the sums the Usage & Costs page shows, and only then the
 *     originals go, a page at a time, in the commit that makes their copies count. The totals are compared once more after.
 * The day between lets a backup hold the copies before the originals leave. A difference moves nothing: the copies are
 * dropped and made again.
 *
 * `checkArchive`, at every pass's start, puts right what happened outside this build: an older one that ran for a while (it
 * knows no archive: it stores old responses again and builds sums without the archived rows), a usage.sqlite that was put
 * back or wiped, an archive that could not be read for a time.
 */
import { setImmediate } from 'node:timers/promises';
import Database from '../../lib/sqlite.js';
import { readOffThread } from '../../lib/sqlite-read-worker.js';
import { log } from '../../logging/index.js';
import { equalRows, packDay, RESPONSE_COLUMNS, type DayTotals, type ResponseRow } from './response-archive.js';
import type { ResponseUsageStore } from './response-store.js';

/** A response's own row stays in usage.sqlite this long; the page's sums never go. */
export const ARCHIVE_AFTER_DAYS = 90;
/** How long a copy waits beside its original. */
export const MOVE_AFTER_MS = 24 * 3_600_000;
/** How much a round copies: a busy day is 45,000 rows. */
const ROUND_ROWS = 150_000;
/** How many of the oldest days may be archived (null: every old one). The first release moves only a few, to see the page's numbers hold on real data. */
export const ARCHIVE_FIRST_DAYS: number | null = 3;
const PAGE = 50;

export interface ArchiveRoundOpts { now?: number; firstDays?: number | null; rows?: number; moveAfterMs?: number }
export interface ArchiveRound { moved: number; copied: number; through: string; refused?: string }

export async function archiveOldResponses(store: ResponseUsageStore, opts: ArchiveRoundOpts = {}): Promise<ArchiveRound | null> {
  const { archive, rollup } = store;
  const now = opts.now ?? Date.now();
  if (!archive.file || !rollup.isReady() || !await archive.whole()) return null;
  const round: ArchiveRound = { moved: 0, copied: 0, through: '' };
  const waiting = archive.waiting();
  if (waiting?.at) {
    if (now - waiting.at < (opts.moveAfterMs ?? MOVE_AFTER_MS)) return null;
    round.refused = await move(store, waiting.last, round);
  }
  if (round.refused) log.usage.error('usage archive: nothing more is moved; the copies are made again', { why: round.refused });
  while (archive.waiting()) { archive.dropWaiting(PAGE); await setImmediate(); } // refused, or a copy cut short
  if (!round.refused) round.copied = await copy(store, now, opts);
  round.through = archive.through();
  if (round.moved || round.copied || round.refused) log.usage.info('usage archive round', { ...round });
  return round;
}

/** Adds the oldest rows to the archive. The number of them. */
async function copy(store: ResponseUsageStore, now: number, opts: ArchiveRoundOpts): Promise<number> {
  const { archive, database: db } = store;
  const firstDays = opts.firstDays === undefined ? ARCHIVE_FIRST_DAYS : opts.firstDays;
  let to = store.dayOf(now - ARCHIVE_AFTER_DAYS * 86_400_000);
  if (firstDays !== null) {
    let last = archive.get('first_days_to');
    if (!last) {
      const next = db.prepare('SELECT MIN(date) date FROM response_usage WHERE date > ?');
      last = '';
      for (let i = 0; i < firstDays; i++) last = (next.get(last) as { date: string | null }).date ?? last;
      if (last && last < to) archive.set('first_days_to', last);
    }
    if (last < to) to = last;
  }
  const read = db.prepare(`SELECT rowid, ${RESPONSE_COLUMNS.join(', ')} FROM response_usage WHERE (date, rowid) > (?, ?) AND date <= ? ORDER BY date, rowid LIMIT ${PAGE}`);
  const contexts = new Map<string, number>();
  let copied = 0;
  for (let at = { date: '', rowid: 0 }; copied < (opts.rows ?? ROUND_ROWS);) {
    const page = read.all(at.date, at.rowid, to) as (ResponseRow & { rowid: number })[];
    if (!page.length) break;
    at = page.at(-1)!;
    const rows = page.filter(r => packDay(r.date) !== null); // a date of no known form stays
    if (rows.length && !copied) archive.copyDone(0); // under way: cut short, it is made again
    if (rows.length) archive.append(rows, contexts);
    copied += rows.length;
    await setImmediate();
  }
  if (copied) archive.copyDone(now);
  return copied;
}

/** Moves the waiting copies up to `last`. Why not, when something differs. */
async function move(store: ResponseUsageStore, last: number, round: ArchiveRound): Promise<string | undefined> {
  const { archive, rollup, database: db } = store;
  const original = db.prepare(`SELECT ${RESPONSE_COLUMNS.join(', ')} FROM response_usage WHERE id = ?`);
  const first = archive.lastN();
  let from = '', to = '';
  const back = new Database(archive.file!, { readonly: true });
  try {
    for (let at = first; at < last;) {
      const page = archive.page(at, PAGE, last, back);
      if (!page?.rows.length) return 'a copy cannot be read back';
      const other = page.rows.find(row => !equalRows(original.get(row.id) as ResponseRow | undefined, row));
      if (other) return `a copy of ${other.date} differs from its original`;
      for (const { date } of page.rows) { if (!from || date < from) from = date; if (date > to) to = date; }
      at = page.last;
      await setImmediate();
    }
  } finally { back.close(); }
  const before = await archive.totals(from, to);
  const off = differ(before.rows, before.sums);
  if (off) { rollup.redoSums(); return `${off} by its responses and by the page's sums; they are built again`; }

  for (let going = true; going && archive.lastN() < last;) {
    // Alone with the sums: a rebuild in the middle of it would read a row in both files, or in none.
    going = await rollup.exclusive(async () => {
      if (!rollup.isReady()) return false;
      if (archive.lastN() === 0) rollup.archiveCounted();
      return archive.take(PAGE, last);
    });
    await setImmediate();
  }
  round.moved = archive.lastN() - first;
  archive.noteCounted();
  if (!await archive.whole(true)) return 'the archive cannot be read whole after the move';
  const after = await archive.totals(from, to);
  const changed = differ(before.rows, after.rows) ?? differ(after.rows, after.sums);
  if (changed) return `${changed} after the move`;
  return archive.lastN() < last ? 'an original changed while the others moved' : undefined;
}

/** The first day two lists of totals differ on, in words. */
function differ(a: readonly DayTotals[], b: readonly DayTotals[]): string | undefined {
  const other = new Map(b.map(d => [d.date, d]));
  for (const d of a) {
    const o = other.get(d.date);
    const key = (['calls', 'input', 'output', 'read', 'write'] as const).find(k => d[k] !== o?.[k]);
    if (key) return `the ${key} of ${d.date} are ${d[key]} and ${o?.[key] ?? 0}`;
  }
  return b.find(d => !a.some(x => x.date === d.date)) && `one list has a day more`;
}

export async function checkArchive(store: ResponseUsageStore): Promise<void> {
  const { archive, rollup, database: db } = store;
  if (!archive.file) return;
  try {
    if (archive.takeUpAgain()) {
      log.usage.warn('usage archive: usage.sqlite had lost its archived days; they count again', { through: archive.through() });
      rollup.redoSums();
    }
    if (archive.lastN() === 0 || !await archive.whole(true)) return;
    archive.noteCounted();
    const top = (db.prepare('SELECT MAX(rowid) n FROM response_usage').get() as { n: number | null }).n ?? 0;
    const seen = Number(archive.get('checked') ?? 0);
    const twice = await archive.doubled(seen > top ? 0 : seen);
    const pair = db.prepare('SELECT session_id sessionId, date FROM response_usage WHERE rowid = ?'), drop = db.prepare('DELETE FROM response_usage WHERE rowid = ?');
    for (let i = 0; i < twice.length; i += PAGE) {
      db.transaction(() => {
        for (const n of twice.slice(i, i + PAGE)) { const p = pair.get(n) as { sessionId: string; date: string }; store.owe(p.sessionId, p.date); drop.run(n); }
      })();
      await setImmediate();
    }
    archive.set('checked', top);
    if (twice.length) log.usage.warn('usage archive: responses stored a second time are out again', { rows: twice.length });
    if (rollup.archiveOwed()) rollup.redoSums();
    await store.payOwed();
    if (rollup.isReady()) {
      const [[held], [summed]] = await readOffThread(db, [{ sql: 'SELECT COUNT(*) n FROM response_usage WHERE date <= ?', args: [archive.through()] },
        { sql: "SELECT COALESCE(SUM(calls), 0) n FROM usage_rollup WHERE engine = 'claude' AND date <= ?", args: [archive.through()] }]) as { n: number }[][] as [[{ n: number }], [{ n: number }]];
      if (held.n + archive.lastN() !== summed.n) {
        log.usage.warn('usage archive: the sums of its days are not those of its rows; they are built again', { responses: held.n + archive.lastN(), summed: summed.n });
        rollup.redoSums();
      }
    }
    if (!rollup.isReady()) await rollup.backfill();
  } catch (err) {
    log.usage.warn('usage archive: the check failed; it runs again at the next pass', { error: err instanceof Error ? err.message : String(err) });
  }
}
