/**
 * A JSON store of rows whose old rows no longer change, kept in two files: `file` with the rows
 * still changing, and `settledFile` with the rest. A small change then writes the small file.
 *
 * Why (2026-12-22): the live server wrote session-requests.json (1.15 MB) whole about 1,000 times a
 * day, 1.2 GB, each time for one row of about 500; almost all of them had been answered for hours.
 *
 * The rules, so that every reader and every copy gets the whole truth:
 *  - A read is both files together. A row in both is `file`'s: a settled row that changes again is
 *    written there, and the old version in the settled file is passed over.
 *  - A row is written to the settled file first and leaves `file` only once the settled file has held
 *    it for LEAVE_AFTER_MS. So a crash between two writes loses nothing, and neither does a copy that
 *    takes the two files at different moments (a backup, a snapshot of the data home).
 *  - A row removed while the settled file still holds it is named in `file` (GONE_KEY) until the
 *    settled file is next written.
 *  - The settled file is written when leaving its rows out has cost as much as writing it does.
 *
 * An older Walnut reads and writes `file` alone, in the format it knows: it sees every row but the
 * long settled ones, never touches the settled file, and this one reads both again after an upgrade.
 * So `settled` names only rows nothing waits on (an answered request, never an unanswered one), and
 * this fits no store where a missing row changes what runs (cron-jobs.json: an older Walnut would run
 * no such routine).
 */
import fs from 'node:fs/promises';
import { updateJsonFile, writeJsonText } from './fs.js';
import { log } from '../logging/index.js';
import { keptStampOf, readJsonFileKept } from './json-kept.js';

/** A row leaves `file` once the settled file has held it this long. */
export const LEAVE_AFTER_MS = 2 * 60 * 60_000;
/** In `file`: the ids of removed rows the settled file still holds. */
export const GONE_KEY = 'settledGone';

export interface SettledRowsSpec<R> {
  /** The live file, `{ [key]: rows }`: the one every Walnut knows. */
  file: () => string;
  /** `{ version, at, [key]: rows }`, `at` when it was written (ms). */
  settledFile: () => string;
  key: string;
  id: (row: R) => string;
  /** Nothing waits on the row, and it is not expected to change again. One that does change is still written and read right. */
  settled: (row: R, nowMs: number) => boolean;
  /** Of both files. */
  mode?: number;
}

export interface SettledRowsFile<R> {
  /** Every row, shared and frozen while the files are unchanged (utils/json-kept.ts). */
  read(options?: { readErrors?: 'fallback' | 'throw' }): Promise<readonly R[]>;
  /** Locked read-modify-write of every row. `fn` returns the rows to keep, or undefined to write nothing; it never changes a row in place. */
  update(fn: (rows: R[]) => R[] | undefined | Promise<R[] | undefined>): Promise<void>;
  /** Changes with every write of either file, from any process; null when it cannot tell (json-kept.ts keptStampOf). */
  stamp(): Promise<string | null>;
  /** Removes both files. */
  remove(): Promise<void>;
}

type Stored = Record<string, unknown>;

const errText = (err: unknown): string => (err instanceof Error ? err.message : String(err));

export function settledRowsFile<R extends object>(spec: SettledRowsSpec<R>): SettledRowsFile<R> {
  const { key, id, settled, mode } = spec;
  /** Characters `file` was written with for rows the settled file could hold, since that was last written. */
  let repeated = 0;
  let merged: { live: Stored; old: Stored; rows: readonly R[] } | null = null;

  const empty = (): Stored => ({ [key]: [] });
  const isRow = (r: unknown): r is R => !!r && typeof r === 'object';
  function rowsOf(stored: Stored | null): R[] {
    const rows = stored?.[key];
    if (!Array.isArray(rows)) return [];
    return rows.every(isRow) ? rows as R[] : rows.filter(isRow);
  }

  /** About what writing `rows` costs; asked of the settled rows at every write, worked out once per version of them. */
  const chars = new WeakMap<R[], number>();
  function charsOf(rows: R[]): number {
    if (!rows.length) return 0;
    let n = chars.get(rows);
    if (n === undefined) chars.set(rows, n = JSON.stringify(rows).length);
    return n;
  }

  function together(live: Stored, old: Stored): R[] {
    const rows = rowsOf(live);
    const passed = new Set<string>(Array.isArray(live?.[GONE_KEY]) ? live[GONE_KEY] as string[] : []);
    for (const r of rows) passed.add(id(r));
    return [...rowsOf(old).filter((r) => !passed.has(id(r))), ...rows];
  }

  /**
   * The settled file under the lock. One that cannot be read fails the write: taken for empty, it
   * would be written over. One that is no JSON is set aside, so the live rows go on.
   */
  async function oldToWrite(): Promise<Stored> {
    const file = spec.settledFile();
    try {
      return await readJsonFileKept<Stored>(file, empty(), { readErrors: 'throw' });
    } catch (err) {
      if (!errText(err).startsWith('Failed to parse')) throw err;
      const aside = `${file}.corrupt-${Date.now()}`;
      await fs.rename(file, aside);
      log.web.error('settled rows no longer parse; set aside', { file, aside, error: errText(err) });
      return empty();
    }
  }

  /** The live file's next text for `next`; writes the settled file first when it is time. */
  async function split(next: R[], before: Stored, stored: Stored): Promise<Stored> {
    const now = Date.now();
    const old = rowsOf(stored);
    const heldLong = typeof stored?.at !== 'number' || now - stored.at >= LEAVE_AFTER_MS;
    const inLive = new Set(rowsOf(before).map(id));
    const oldById = new Map(old.map((r) => [id(r), r] as const));
    const live: R[] = [];
    const movable = new Map<string, R>();
    let movableChars = 0;
    for (const r of next) {
      const held = oldById.get(id(r));
      // Read from the settled file and not changed: it is only there.
      if (held === r) continue;
      if (settled(r, now)) {
        const text = JSON.stringify(r);
        if (held && JSON.stringify(held) === text) {
          // Held long enough, or already left (a caller that copied every row).
          if (heldLong || !inLive.has(id(r))) continue;
        } else {
          movable.set(id(r), r);
          movableChars += text.length;
        }
      }
      live.push(r);
    }
    const here = new Set(next.map(id));
    const kept = old.filter((r) => here.has(id(r)));
    repeated += movableChars;
    if (movable.size && heldLong && repeated >= charsOf(old) + movableChars) {
      const rows = kept.map((r) => movable.get(id(r)) ?? r);
      for (const [k, r] of movable) if (!oldById.has(k)) rows.push(r);
      repeated = 0;
      try {
        // Durable: it is about to be the only place of these rows, and it is written a few times a day.
        await writeJsonText(spec.settledFile(), JSON.stringify({ version: 1, at: now, [key]: rows }) + '\n', { mode, durable: true });
        return { [key]: live };
      } catch (err) {
        // `live` still holds every row it would have moved: the caller's change is written all the same.
        log.web.warn('settled rows not written; they stay in the live file', { file: spec.settledFile(), error: errText(err) });
      }
    }
    const gone = kept.length === old.length ? [] : old.filter((r) => !here.has(id(r))).map(id);
    return { [key]: live, ...(gone.length ? { [GONE_KEY]: gone } : {}) };
  }

  return {
    async read(options = {}) {
      const live = await readJsonFileKept<Stored>(spec.file(), empty(), options);
      const old = await readJsonFileKept<Stored>(spec.settledFile(), empty(), options);
      if (merged?.live !== live || merged.old !== old) merged = { live, old, rows: Object.freeze(together(live, old)) };
      return merged.rows;
    },
    async update(fn) {
      await updateJsonFile<Stored>(spec.file(), empty(), async (live) => {
        const old = await oldToWrite();
        const next = await fn(together(live, old));
        return next ? await split(next, live, old) : live;
      }, { mode });
    },
    async stamp() {
      const [live, old] = await Promise.all([keptStampOf(spec.file()), keptStampOf(spec.settledFile())]);
      return live === null || old === null ? null : `${live}|${old}`;
    },
    async remove() {
      await fs.rm(spec.file(), { force: true });
      await fs.rm(spec.settledFile(), { force: true });
    },
  };
}
