/**
 * Stored typos: the common spellings of the words a person mistyped in text a caller stores beside
 * it, the index-time twin of the query side's spellingFixes (query.ts). A query fixes its own typos;
 * it cannot fix a stored one, so a correctly spelled search missed the word as it was typed
 * (2026-11-19: "permission" never found the task the person had written "permisison" in). Only a
 * word the index barely holds is checked, newest first, and only a word one edit away
 * (transpositions included) that is TYPO_MIN_GAIN times as common counts as its fix.
 *
 * Every read of the vocabulary runs on a worker thread (src/lib/sqlite-read-worker.ts), on a
 * connection of its own, in two reads (the counts, then the neighbours of the rare words), each its
 * own snapshot: a word's own count and its ~600 one-edit neighbours are lookups across
 * every FTS segment, and on the loop thread they held every route (2026-12-12 on the Mac, a 1.44 GB
 * index: one count of 16 common words 1,494 ms, the neighbours of a few typos 616 ms, 2.6 s of the
 * day's stalls). A word's own count is bounded too: whether it is in more than STORED_TYPO_MAX_DF
 * docs is all the rule asks, and an exact count walks a common word's whole posting list.
 * The verdicts (a fix or none) are kept in memory and in the index's spelling_fix table for an hour
 * (a verdict judged again and found the same is written back once, at the index's close), and so is the count of a rare word the call did not reach (past STORED_TYPO_MAX_WORDS): the next
 * call counts only words it never saw. A rebuild forgets all of them (forgetSpellingCorrections),
 * and a call that began before it keeps nothing it read (its vocabulary was half built).
 */
import { createHash } from 'node:crypto';
import { readOffThread, type ReadQuery } from '../sqlite-read-worker.js';
import { isSqliteBusy } from '../sqlite.js';
import { writeWithoutWaiting, type SearchDb } from './db.js';
import type { LogFn } from './index.js';
import { editsOne, ftsQuote, TYPO_MIN_FIX_DF, TYPO_MIN_GAIN, TYPO_MIN_WORD, VOCAB_CHUNK, VOCAB_DDL, VOCAB_TABLE } from './query.js';

/** At or under this doc count a word in stored text is checked for a fix. Not the query side's 2:
 *  agents quote a person's typo back in their own transcripts ("permisison" sat in 34 docs on
 *  2026-11-19), while its fix must still be TYPO_MIN_GAIN times as common. */
const STORED_TYPO_MAX_DF = 100;
/** Rare words of one text looked at, newest first (each costs a vocabulary lookup of ~600 edits). */
const STORED_TYPO_MAX_WORDS = 48;
/** Words of one text counted in one call (newest first); the rest wait for the next call. */
const STORED_COUNT_MAX_WORDS = 2000;
/** A word's own count: its docs up to one past STORED_TYPO_MAX_DF, never its whole posting list. */
const OWN_COUNT_SQL = `SELECT count(*) AS n FROM (SELECT rowid FROM doc_fts WHERE doc_fts MATCH ? LIMIT ${STORED_TYPO_MAX_DF + 1})`;
/**
 * A text's reads on the worker: past this the call gives up (no new fixes this time). The longest
 * read measured was 1.5 s (the Mac's 1.44 GB index at load 100, 2026-12-12); a task's sync waits
 * for the lookup, and every later task's sync waits behind it.
 */
const SPELLING_READ_DEADLINE_MS = 5_000;
/** After a failed read of a text, calls for that text read nothing this long (it is indexed without new fixes). */
const SPELLING_FAILURE_COOLDOWN_MS = 60_000;
/** Texts whose read failed, kept per index: past this many the oldest is forgotten. */
const SPELLING_FAILED_TEXTS_MAX = 1_000;
/** The failure line: at most one per this long, with the count since the last one. */
const SPELLING_FAILURE_LOG_EVERY_MS = 10 * 60_000;

/** Each word's fix (or none), per index, for an hour: the next call for the same text costs only
 *  its new words, and a word the index learns the right spelling of later is looked at again.
 *  Kept in the index's spelling_fix table too (db.ts), so a restart starts with them.
 *  `saved`: the `at` its row holds (none: not written yet). */
type StoredFix = { fix: string | null; at: number; rare: boolean; saved?: number };
const storedFixCache = new WeakMap<SearchDb, Map<string, StoredFix>>();
const STORED_FIX_CACHE_MAX = 20_000;
const STORED_FIX_TTL_MS = 3_600_000;
/*
 * A verdict looked at again after its hour and found the same is not written while the index runs:
 * the row says the same, and only its time would move. 2026-12-19: every task he wrote in rewrote
 * all its words' rows each hour it was updated (74 rows, 124 KB of the index's WAL a task in a
 * made-up home of 3,000 tasks, each task's save a transaction of its own), with nothing a search
 * reads changed. The times they were confirmed at go to the table once, in one transaction, when the
 * index closes (saveConfirmedSpelling): a restart within their hour looks none of them up again, as
 * before. A process that ends without its close looks them up again after the restart, as before.
 */

/** A rare word's own count, for the hour, when the call did not judge it (past the rare cap). */
const ownCountCache = new WeakMap<SearchDb, Map<string, { n: number; at: number }>>();
/** Bumped by each forget: a call that began before it keeps nothing. */
const generations = new WeakMap<SearchDb, number>();
const generationOf = (db: SearchDb): number => generations.get(db) ?? 0;

let vocabReads = 0;
/** For tests: the vocabulary statements spellingCorrections has sent to the worker. */
export const _vocabReadsForTesting = (): number => vocabReads;
/**
 * When a read of a text last failed, per index and text (the cooldown). Per text: one text whose
 * read runs past the deadline (a long one, a slow moment) cooled every other text with it, and
 * spelling fixes stopped for the whole index while it was synced again (review of 2026-12-12).
 */
let failedAt = new WeakMap<SearchDb, Map<string, number>>();
/** The failure line's rate limit: when it was last logged, and the failures since. */
const failureLog = { at: 0, since: 0 };
export function _resetSpellingFailuresForTesting(): void { failureLog.at = 0; failureLog.since = 0; failedAt = new WeakMap(); }

function textKey(words: readonly string[]): string {
  return createHash('sha1').update(words.join(' ')).digest('base64');
}

function noteFailure(db: SearchDb, key: string): void {
  let texts = failedAt.get(db);
  if (!texts) { texts = new Map(); failedAt.set(db, texts); }
  texts.delete(key);
  texts.set(key, Date.now());
  if (texts.size > SPELLING_FAILED_TEXTS_MAX) texts.delete(texts.keys().next().value!);
}
/** Tests: run between the save's chunks (after its yield), to land a rebuild there. */
let onSaveChunk: (() => void) | null = null;
export function _onSaveChunkForTesting(fn: (() => void) | null): void { onSaveChunk = fn; }

/**
 * A rebuild changes the whole vocabulary: what spellingCorrections learned before means nothing.
 * Refused for another connection's lock it throws (the stored verdicts are still there), for the
 * caller to call it again (SearchIndex.whenUnlocked); each call forgets what was learned meanwhile.
 */
export function forgetSpellingCorrections(db: SearchDb): void {
  generations.set(db, generationOf(db) + 1);
  failedAt.delete(db);
  storedFixCache.delete(db);
  ownCountCache.delete(db);
  try { db.prepare('DELETE FROM spelling_fix').run(); } catch (err) {
    if (isSqliteBusy(err)) throw err;
    /* an index without the table */
  }
}

/** The verdicts the index kept, still within their hour (older ones are dropped from it). */
function loadStoredFixes(db: SearchDb, now: number): Map<string, StoredFix> {
  const cache = new Map<string, StoredFix>();
  try {
    try {
      writeWithoutWaiting(db, () => db.prepare('DELETE FROM spelling_fix WHERE at <= ?').run(now - STORED_FIX_TTL_MS));
    } catch { /* busy: the read below skips them by their time anyway */ }
    const rows = db.prepare('SELECT word, fix, rare, at FROM spelling_fix LIMIT ?').all(STORED_FIX_CACHE_MAX) as
      Array<{ word: string; fix: string | null; rare: number; at: number }>;
    for (const r of rows) if (now - r.at <= STORED_FIX_TTL_MS) cache.set(r.word, { fix: r.fix, at: r.at, rare: r.rare === 1, saved: r.at });
  } catch { /* an index opened read-only, or without the table: the verdicts live in memory only */ }
  return cache;
}

/** Verdicts written in one transaction: a long text's hundreds of new words are kept a slice at a time. */
const SAVE_CHUNK = 200;

/** Verdict rows written per index since it opened (the memory sample names them). */
const rowsSaved = new WeakMap<SearchDb, number>();
export const spellingRowsSaved = (db: SearchDb): number => rowsSaved.get(db) ?? 0;

/** `generation`: the call's; a forget between two chunks stops the save (its verdicts are void). */
async function saveStoredFixes(db: SearchDb, fresh: ReadonlyArray<[string, StoredFix]>, generation: number): Promise<void> {
  for (let i = 0; i < fresh.length; i += SAVE_CHUNK) {
    if (i > 0) { await new Promise<void>((resolve) => setImmediate(resolve)); onSaveChunk?.(); }
    if (generationOf(db) !== generation) return;
    try {
      const put = db.prepare('INSERT OR REPLACE INTO spelling_fix (word, fix, rare, at) VALUES (?, ?, ?, ?)');
      const chunk = fresh.slice(i, i + SAVE_CHUNK);
      writeWithoutWaiting(db, () => db.transaction(() => { for (const [w, v] of chunk) put.run(w, v.fix, v.rare ? 1 : 0, v.at); })());
      // The cache holds these same objects: each now says what its row holds.
      for (const [, v] of chunk) v.saved = v.at;
      rowsSaved.set(db, spellingRowsSaved(db) + chunk.length);
    } catch { return; /* kept in memory; the next restart looks these words up again */ }
  }
}

/**
 * At the index's close: the verdicts confirmed within their hour and not written since (found the
 * same while the index ran), written with the time they were confirmed at, in one transaction.
 * Synchronous (the close is); a lock held by another connection skips it (those words are looked
 * up again after the restart). Returns the rows written.
 */
export function saveConfirmedSpelling(db: SearchDb, now = Date.now()): number {
  const cache = storedFixCache.get(db);
  if (!cache) return 0;
  const confirmed = [...cache].filter(([, v]) => v.saved !== undefined && v.at > v.saved && now - v.at <= STORED_FIX_TTL_MS);
  if (confirmed.length === 0) return 0;
  try {
    const put = db.prepare('INSERT OR REPLACE INTO spelling_fix (word, fix, rare, at) VALUES (?, ?, ?, ?)');
    writeWithoutWaiting(db, () => db.transaction(() => { for (const [w, v] of confirmed) put.run(w, v.fix, v.rare ? 1 : 0, v.at); })());
  } catch { return 0; /* busy, read-only or closed: looked up again after the restart */ }
  for (const [, v] of confirmed) v.saved = v.at;
  rowsSaved.set(db, spellingRowsSaved(db) + confirmed.length);
  return confirmed.length;
}

/** Tests: `ms` more passed for every verdict and count this index holds in memory (its hour, its row's age). */
export function _ageSpellingForTesting(db: SearchDb, ms: number): void {
  for (const v of storedFixCache.get(db)?.values() ?? []) { v.at -= ms; if (v.saved !== undefined) v.saved -= ms; }
  for (const c of ownCountCache.get(db)?.values() ?? []) c.at -= ms;
}

/** The rows of `queries`, read off the loop thread (in place for an index with no file). */
function readVocabulary(db: SearchDb, queries: ReadQuery[], prelude: readonly string[] = []): Promise<Array<Array<Record<string, unknown>>>> {
  vocabReads += queries.length;
  return readOffThread(db, queries, { prelude, deadlineMs: SPELLING_READ_DEADLINE_MS });
}

/**
 * The common spellings of the misspelled words in `text`, for a caller to store beside it. The
 * words already in `text` are left out. `complete` is false when the reads failed or did not
 * finish (the call then names no new fix; the next one looks again); `learned` counts the words it
 * judged, so a caller can tell a call that made progress from one that failed.
 */
export async function spellingCorrections(db: SearchDb, text: string, log?: LogFn): Promise<{ fixes: string[]; complete: boolean; learned: number }> {
  const seen = new Set<string>();
  const words: string[] = [];
  const all = text.toLowerCase().match(/[a-z]+/g) ?? [];
  for (let i = all.length - 1; i >= 0; i--) {
    const w = all[i];
    if (w.length >= TYPO_MIN_WORD && !seen.has(w)) { seen.add(w); words.push(w); }
  }
  if (words.length === 0) return { fixes: [], complete: true, learned: 0 };
  const generation = generationOf(db);
  const now = Date.now();
  let cache = storedFixCache.get(db);
  if (!cache) { cache = loadStoredFixes(db, now); storedFixCache.set(db, cache); }
  if (cache.size > STORED_FIX_CACHE_MAX) {
    cache = new Map();
    storedFixCache.set(db, cache);
    try { writeWithoutWaiting(db, () => db.prepare('DELETE FROM spelling_fix').run()); } catch { /* memory only */ }
  }
  const stale = (w: string) => { const hit = cache.get(w); return !hit || now - hit.at > STORED_FIX_TTL_MS; };
  let counted = ownCountCache.get(db);
  if (!counted || counted.size > STORED_FIX_CACHE_MAX) { counted = new Map(); ownCountCache.set(db, counted); }
  const countedNow = (w: string): number | undefined => {
    const hit = counted!.get(w);
    return hit && now - hit.at <= STORED_FIX_TTL_MS ? hit.n : undefined;
  };
  const fresh = words.filter((w) => stale(w) && countedNow(w) === undefined).slice(0, STORED_COUNT_MAX_WORDS);
  let complete = true;
  let failed = false;
  /** The verdicts to write now: new or changed (one found the same waits for the close). */
  const learned: Array<[string, StoredFix]> = [];
  let judged = 0;
  const remember = (word: string, v: StoredFix) => {
    const had = cache.get(word);
    judged++;
    if (had && had.saved !== undefined && had.fix === v.fix && had.rare === v.rare) {
      cache.set(word, { ...v, saved: had.saved });
      return;
    }
    cache.set(word, v);
    learned.push([word, v]);
  };
  // A read of this text failed a moment ago (a worker that does not start, a deadline): it is
  // indexed without new fixes, and its next write looks again.
  const key = textKey(words);
  const cooling = Date.now() - (failedAt.get(db)?.get(key) ?? -Infinity) < SPELLING_FAILURE_COOLDOWN_MS;
  if (cooling) complete = false;
  else try {
    // 1. Each new word's own count, bounded.
    const own = new Map<string, number>();
    for (const w of words) { const n = stale(w) ? countedNow(w) : undefined; if (n !== undefined) own.set(w, n); }
    const countedFresh = new Map<string, number>();
    if (fresh.length > 0) {
      const counts = await readVocabulary(db, fresh.map((w) => ({ sql: OWN_COUNT_SQL, args: [ftsQuote(w)] })));
      fresh.forEach((w, i) => { const n = Number(counts[i]?.[0]?.n ?? 0); own.set(w, n); countedFresh.set(w, n); });
    }
    // 2. The newest STORED_TYPO_MAX_WORDS rare words of the text, counted across calls (the ones
    //    already judged within the hour count too): a word in more docs than the rule's bound is
    //    spelled right; the rest are looked up among their one-edit neighbours.
    const look: string[] = [];
    let rare = 0;
    for (const word of words) {
      const hit = stale(word) ? undefined : cache.get(word);
      if (hit) {
        if (hit.rare && ++rare >= STORED_TYPO_MAX_WORDS) break;
        continue;
      }
      const n = own.get(word);
      if (n === undefined) { complete = false; break; } // past this call's count: the next call
      if (n > STORED_TYPO_MAX_DF) { remember(word, { fix: null, at: now, rare: false }); continue; }
      look.push(word);
      if (++rare >= STORED_TYPO_MAX_WORDS) break;
    }
    // A word counted past the break that is spelled right needs no count again within the hour, and
    // a rare one keeps its count for the call that reaches it.
    for (const [word, n] of own) if (n > STORED_TYPO_MAX_DF && stale(word)) remember(word, { fix: null, at: now, rare: false });
    // (A forget meanwhile left this map behind: what lands in it is never read.)
    for (const [word, n] of countedFresh) if (n <= STORED_TYPO_MAX_DF && stale(word)) counted.set(word, { n, at: now });
    // 3. Their neighbours' counts, one statement per chunk of a word's edits, in the order the
    //    lookup on the loop read them (the first of two equally common fixes wins, as it did).
    if (look.length > 0) {
      const queries: ReadQuery[] = [];
      const owner: string[] = [];
      for (const word of look) {
        const edits = editsOne(word);
        for (let i = 0; i < edits.length; i += VOCAB_CHUNK) {
          const chunk = edits.slice(i, i + VOCAB_CHUNK);
          queries.push({ sql: `SELECT term, doc FROM ${VOCAB_TABLE} WHERE term IN (${chunk.map(() => '?').join(',')})`, args: chunk });
          owner.push(word);
        }
      }
      const rows = await readVocabulary(db, queries, [VOCAB_DDL]);
      const near = new Map<string, Map<string, number>>();
      rows.forEach((found, i) => {
        const m = near.get(owner[i]!) ?? new Map<string, number>();
        for (const r of found as Array<{ term: string; doc: number }>) m.set(r.term, r.doc);
        near.set(owner[i]!, m);
      });
      for (const word of look) {
        const minFix = Math.max(TYPO_MIN_FIX_DF, TYPO_MIN_GAIN * ((own.get(word) ?? 0) + 1));
        const best = [...(near.get(word) ?? [])].filter(([, c]) => c >= minFix).sort((a, b) => b[1] - a[1])[0];
        remember(word, { fix: best ? best[0] : null, at: now, rare: true });
      }
    }
  } catch (err) {
    // A failed or late read: what was learned before it is kept, the rest is looked at next time.
    // It is no progress (a caller that calls again while a call judged something stops here).
    complete = false;
    failed = true;
    // A read that began before a rebuild says nothing of the rebuilt index.
    if (generationOf(db) === generation) noteFailure(db, key);
    failureLog.since += 1;
    if (Date.now() - failureLog.at >= SPELLING_FAILURE_LOG_EVERY_MS) {
      log?.('warn', 'hybrid-search: a spelling lookup\'s vocabulary read failed; stored text gets no new spelling fixes while it fails', {
        error: err instanceof Error ? err.message : String(err), failures: failureLog.since,
      });
      failureLog.at = Date.now();
      failureLog.since = 0;
    }
  }
  // Failures counted since the last line, and reads that work again: said once, at the same rate.
  if (!failed && !cooling && failureLog.since > 0 && Date.now() - failureLog.at >= SPELLING_FAILURE_LOG_EVERY_MS) {
    log?.('info', 'hybrid-search: spelling lookups read the vocabulary again', { failures: failureLog.since });
    failureLog.at = Date.now();
    failureLog.since = 0;
  }
  // A rebuild ended meanwhile: what this call read was a vocabulary half built, and the rebuild
  // forgot every verdict. Nothing of it is kept or named.
  if (generationOf(db) !== generation) return { fixes: [], complete: false, learned: 0 };
  await saveStoredFixes(db, learned, generation);
  // The same, for a rebuild that ended while the save yielded between its chunks.
  if (generationOf(db) !== generation) return { fixes: [], complete: false, learned: 0 };
  const fixes: string[] = [];
  for (const word of words) {
    const fix = cache.get(word)?.fix;
    if (fix && !seen.has(fix) && !fixes.includes(fix)) fixes.push(fix);
  }
  return { fixes, complete, learned: failed ? 0 : judged };
}
