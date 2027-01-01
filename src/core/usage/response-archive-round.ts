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
import fs from 'node:fs';
import path from 'node:path';
import Database from '../../lib/sqlite.js';
import { readOffThread } from '../../lib/sqlite-read-worker.js';
import { checkpointOffThread } from '../sqlite-wal-checkpoint.js';
import { vacuumOffThread } from '../../lib/sqlite-vacuum.js';
import { noteDiskWrite } from '../observability/disk-writes.js';
import { log } from '../../logging/index.js';
import { WAL_KEEP_BYTES } from './tracker.js';
import { equalRows, packDay, RESPONSE_COLUMNS, type DayTotals, type ResponseRow } from './response-archive.js';
import type { ResponseUsageStore } from './response-store.js';

/** A response's own row stays in usage.sqlite this long; the page's sums never go. */
export const ARCHIVE_AFTER_DAYS = 90;
/** How long a copy waits beside its original. */
export const MOVE_AFTER_MS = 24 * 3_600_000;
/** How much a round copies: a busy day is 45,000 rows. */
const ROUND_ROWS = 400_000;
const PAGE = 50;
/** Rows a copy or a move takes between two checkpoints: each leaves about 5 KB in the log, which would hold the whole round otherwise (2 GB). */
const ROWS_A_LOG = 40_000;
/** The loop's other work goes between two pages. */
const nextTurn = (): Promise<void> => new Promise((resolve) => { setImmediate(resolve); });
/** usage.sqlite is written anew when at least this much of it, and this many bytes, is room its rows left. */
const EMPTY_PART = 0.2, EMPTY_BYTES = 256 * 1024 * 1024;
/** Free disk space it takes first: it writes the rows that are left twice, beside whatever else fills the disk meanwhile. */
const FREE_BYTES = 30 * 1024 ** 3;

/** `until`: no day after it. `shrink`: the bounds of `giveBack`. `logRows`, `logBytes`: the bounds of the archive's log. */
export interface ArchiveRoundOpts { now?: number; until?: string; rows?: number; moveAfterMs?: number; logRows?: number; logBytes?: number; shrink?: { emptyBytes: number; freeBytes: number } }
export interface ArchiveRound { moved: number; copied: number; through: string; refused?: string }

export async function archiveOldResponses(store: ResponseUsageStore, opts: ArchiveRoundOpts = {}): Promise<ArchiveRound | null> {
  const { archive, rollup } = store;
  const now = opts.now ?? Date.now();
  // `behind`: usage.sqlite lost what it counts from the archive; the next pass begins with taking it up again.
  if (!archive.file || !rollup.isReady() || !await archive.whole() || archive.behind()) return null;
  const round: ArchiveRound = { moved: 0, copied: 0, through: '' };
  await emptyLog(archive.file, opts.logBytes);
  const waiting = archive.waiting();
  if (waiting?.at) {
    if (now - waiting.at < (opts.moveAfterMs ?? MOVE_AFTER_MS)) return null;
    round.refused = await move(store, waiting, round);
    archive.note();
  }
  if (round.refused) log.usage.error('usage archive: nothing more is moved; the copies are made again', { why: round.refused });
  while (archive.waiting()) { // refused, or a copy cut short
    if (!archive.dropWaiting(PAGE)) { round.refused = 'usage.sqlite no longer holds a response whose copy waits: the copies stay'; log.usage.error(`usage archive: ${round.refused}`); break; }
    await nextTurn();
  }
  if (!round.refused) round.copied = await copy(store, now, opts);
  round.through = archive.through();
  if (round.moved || round.copied || round.refused) log.usage.info('usage archive round', { ...round });
  // Not while many old rows are still to move: a day's rows are far under a quarter of a round.
  if (round.moved && round.copied * 4 < (opts.rows ?? ROUND_ROWS)) await giveBack(store, opts.shrink);
  return round;
}

/**
 * Deleted rows leave their room in the file, for the rows that come: each day takes what a day's move left. The first moves
 * leave far more than that, so the file is written anew once and the disk gets it back. On a worker; the page reads on, what
 * else writes this file waits for the sums' turn, or puts its rows aside (tracker.ts). Stopped in the middle, nothing changed,
 * and a later round does it.
 */
async function giveBack(store: ResponseUsageStore, { emptyBytes, freeBytes } = { emptyBytes: EMPTY_BYTES, freeBytes: FREE_BYTES }): Promise<void> {
  const { archive, rollup, database: db } = store, file = db.name;
  const count = (pragma: string) => Number(db.pragma(pragma, { simple: true }));
  const pageBytes = count('page_size'), pages = count('page_count'), empty = count('freelist_count');
  if (empty < pages * EMPTY_PART || empty * pageBytes < emptyBytes) return;
  const disk = await fs.promises.statfs(path.dirname(file));
  if (disk.bavail * disk.bsize < freeBytes) { log.usage.info('usage.sqlite keeps its empty room: too little free disk to write it anew', { emptyBytes: empty * pageBytes }); return; }
  const at = Date.now(), last = topRow(db);
  await rollup.exclusive(async () => {
    try {
      await vacuumOffThread(file, noteDiskWrite, { heldToTheEnd: true });
      log.usage.info('usage.sqlite written anew', { fromBytes: pages * pageBytes, toBytes: count('page_count') * pageBytes, ms: Date.now() - at });
    } catch (err) { log.usage.warn('usage.sqlite was not written anew; a later round tries again', { error: err instanceof Error ? err.message : String(err) }); }
    // A VACUUM may number rows anew: then those looked at are looked at again.
    if (topRow(db) !== last) archive.set('checked', 0);
  });
}

/**
 * Gives the disk back the archive's log once it is over `bytes`: nothing writes that file for a day after a copy, and its log
 * would lie there as big as the copy made it. On a worker; only this pass writes the file, so nobody waits for its lock.
 */
async function emptyLog(file: string, bytes = WAL_KEEP_BYTES): Promise<void> {
  const size = await fs.promises.stat(`${file}-wal`).then(s => s.size, () => 0);
  if (size <= bytes) return;
  const done = await checkpointOffThread(file, undefined, 'TRUNCATE');
  if (!done.ok || done.busy) log.usage.info("usage archive: its log keeps its room; the next pass tries again", { bytes: size, why: done.message ?? 'a reader holds it' });
}

/** Adds the oldest rows to the archive. The number of them. */
async function copy(store: ResponseUsageStore, now: number, opts: ArchiveRoundOpts): Promise<number> {
  const { archive, database: db } = store;
  const old = store.dayOf(now - ARCHIVE_AFTER_DAYS * 86_400_000), to = opts.until && opts.until < old ? opts.until : old;
  // One day after the other: `date = ?` finds its place in the date index at once, however many rows the day has.
  const read = db.prepare(`SELECT rowid, ${RESPONSE_COLUMNS.join(', ')} FROM response_usage WHERE date = ? AND rowid > ? ORDER BY rowid LIMIT ${PAGE}`);
  const nextDay = db.prepare('SELECT MIN(date) date FROM response_usage WHERE date > ?');
  const contexts = new Map<string, number>();
  let copied = 0, after = 0, logged = 0;
  for (let day = (nextDay.get('') as { date: string | null }).date; day !== null && day <= to && copied < (opts.rows ?? ROUND_ROWS);) {
    const page = read.all(day, after) as (ResponseRow & { rowid: number })[];
    if (!page.length) { day = (nextDay.get(day) as { date: string | null }).date; after = 0; continue; }
    after = page.at(-1)!.rowid;
    const rows = page.filter(r => packDay(r.date) !== null); // a date of no known form stays
    if (rows.length && !copied) archive.copyDone(0); // under way: cut short, it is made again
    if (rows.length) archive.append(rows, contexts);
    copied += rows.length;
    if (copied - logged >= (opts.logRows ?? ROWS_A_LOG)) { logged = copied; await emptyLog(archive.file!, opts.logBytes); }
    await nextTurn();
  }
  if (copied) { archive.copyDone(now); await emptyLog(archive.file!, opts.logBytes); }
  return copied;
}

/** Moves the waiting copies up to `last`. Why not, when something differs. */
async function move(store: ResponseUsageStore, waiting: { last: number; at: number }, round: ArchiveRound): Promise<string | undefined> {
  const { archive, rollup, database: db } = store;
  const { last } = waiting;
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
      await nextTurn();
    }
  } finally { back.close(); }
  const before = await archive.totals(from, to);
  const off = differ(before.rows, before.sums);
  if (off) { rollup.redoSums(); return `${off} by its responses and by the page's sums; they are built again`; }

  await archive.moving(last);
  await takeAll(store, waiting);
  round.moved = archive.lastN() - first;
  if (!await archive.whole(true)) return 'the archive cannot be read whole after the move';
  const after = await archive.totals(from, to);
  const changed = differ(before.rows, after.rows) ?? differ(after.rows, after.sums);
  if (changed) return `${changed} after the move`;
  return archive.lastN() < last ? 'an original changed while the others moved' : undefined;
}

/** Moves the waiting copies a page at a time, until one is not what its original is. */
async function takeAll(store: ResponseUsageStore, waiting: { last: number; at: number }): Promise<void> {
  const { archive, rollup } = store;
  let logged = archive.lastN();
  for (let going = true; going && archive.lastN() < waiting.last;) {
    // Nothing else writes much meanwhile, so the log is copied whole and begins again.
    if (archive.lastN() - logged >= ROWS_A_LOG) { logged = archive.lastN(); await checkpointOffThread(store.database.name); }
    // Alone with the sums: a rebuild in the middle of it would read a row in both files, or in none.
    going = await rollup.exclusive(async () => {
      if (!rollup.isReady()) return false;
      if (archive.lastN() === 0) rollup.archiveCounted();
      return archive.take(PAGE, waiting);
    });
    await nextTurn();
  }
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
    const cut = archive.cutShort();
    if (cut && await archive.whole(true)) {
      await takeAll(store, cut);
      archive.note(); // what it could not move is copied again
      log.usage.info('usage archive: a move that was cut short went on', { archived: archive.lastN(), left: cut.last - archive.lastN() });
    }
    if (await archive.takeUpAgain()) {
      log.usage.warn('usage archive: usage.sqlite had lost its archived days; they count again', { through: archive.through() });
      rollup.redoSums();
    }
    if (archive.lastN() === 0) return await checkSums(store);
    if (!await archive.whole(true)) return;
    archive.note();
    const top = topRow(db);
    const seen = Number(archive.get('checked') ?? 0);
    const twice = await archive.doubled(seen > top ? 0 : seen);
    const pair = db.prepare('SELECT session_id sessionId, date FROM response_usage WHERE rowid = ?'), drop = db.prepare('DELETE FROM response_usage WHERE rowid = ?');
    for (let i = 0; i < twice.length; i += PAGE) {
      db.transaction(() => {
        for (const n of twice.slice(i, i + PAGE)) { const p = pair.get(n) as { sessionId: string; date: string }; store.owe(p.sessionId, p.date); drop.run(n); }
      })();
      await nextTurn();
    }
    // No further than the rows go now: a rowid past them is given again.
    archive.set('checked', Math.min(top, topRow(db)));
    if (twice.length) log.usage.warn('usage archive: responses stored a second time are out again', { rows: twice.length });
    if (rollup.archiveOwed()) rollup.redoSums();
    await checkSums(store);
  } catch (err) {
    log.usage.warn('usage archive: the check failed; it runs again at the next pass', { error: err instanceof Error ? err.message : String(err) });
  }
}

/**
 * The page's sums count as many responses as there are, else they are built again: once a day over every day, and at each
 * pass over the archived ones (an older build sums them without the archive's rows).
 */
async function checkSums(store: ResponseUsageStore): Promise<void> {
  const { archive, rollup, database: db } = store;
  await store.payOwed();
  const daily = Date.now() - Number(archive.get('sums_checked_at') ?? 0) >= 24 * 3_600_000;
  if (rollup.isReady() && (daily || archive.lastN() > 0)) {
    const to = daily ? '9999' : archive.through();
    const [[held], [summed]] = await readOffThread(db, [{ sql: 'SELECT COUNT(*) n FROM response_usage WHERE date <= ?', args: [to] },
      { sql: "SELECT COALESCE(SUM(calls), 0) n FROM usage_rollup WHERE engine = 'claude' AND date <= ?", args: [to] }]) as [{ n: number }[], { n: number }[]] as [[{ n: number }], [{ n: number }]];
    const responses = held.n + archive.lastN();
    if (responses !== summed.n) {
      log.usage.warn("the usage page's sums do not count every response; they are built again", { responses, summed: summed.n, to });
      rollup.redoSums();
    }
    if (daily) archive.set('sums_checked_at', Date.now());
  }
  if (!rollup.isReady()) await rollup.backfill();
}

/** The last rowid in use. */
const topRow = (db: ResponseUsageStore['database']): number => (db.prepare('SELECT MAX(rowid) n FROM response_usage').get() as { n: number | null }).n ?? 0;
