import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { AsyncResource } from 'node:async_hooks';
import { log } from '../logging/index.js';
import { writeChangedBlocks } from './changed-blocks.js';
import { withFileLock } from './file-lock.js';
import { asInsideWriteGate, enterWrite, gated, insideWriteGate } from './write-gate.js';
import { selfHealDataDirJson } from './json-conflict-recovery.js';
import { noteJsonIo, noteJsonWriteSkipped } from '../core/observability/json-io.js';
import { noteDiskWrite, noteDiskWriteSkipped } from '../core/observability/disk-writes.js';

/** How a file is written (writeJsonFile, writeJsonText, writeTextFile). */
export interface WriteOptions {
  mode?: number;
  /**
   * The bytes and the rename reach the disk before the write resolves (fsync of the file, then of
   * its directory), for a record a power loss must not roll back (a fence that keeps a message
   * from running twice). Always written, never left out as unchanged.
   */
  durable?: boolean;
  /**
   * What names the content for the unchanged check, in place of the text's own digest: an export
   * passes the hash of its rows, so a fresh timestamp alone does not make it another text.
   */
  contentKey?: string;
  /** Write even when the file holds this content (a caller's own refresh of it). */
  always?: boolean;
}

/**
 * Atomically write JSON to a file (write to tmp, then rename).
 */
export async function writeJsonFile(
  filePath: string,
  data: unknown,
  options: WriteOptions = {},
): Promise<void> {
  await writeJsonText(filePath, jsonFileText(data), options);
}

/** The text writeJsonFile writes for `data`: a caller that skips an unchanged file compares it. */
export function jsonFileText(data: unknown): string {
  return JSON.stringify(data, null, 2) + '\n';
}

/** writeJsonFile for text jsonFileText already made. True when the bytes were written (writeTextFile). */
export async function writeJsonText(
  filePath: string,
  text: string,
  options: WriteOptions = {},
): Promise<boolean> {
  const wrote = await writeTextFile(filePath, text, options);
  if (wrote) noteJsonIo(filePath, false, text.length);
  else noteJsonWriteSkipped(filePath);
  return wrote;
}

/**
 * Atomically write text to a file (write to tmp, then rename). The tmp name is
 * `.open-walnut-<hex>.tmp`, which the data hub's .gitignore leaves out, so a crash mid-write never
 * syncs a half file.
 *
 * A file that still is what this process last wrote to it, asked to hold the same content again,
 * is left as it is (see `lastWritten`): only its mtime moves, as a write would move it, and the
 * answer is false. True when the bytes were written.
 */
export function writeTextFile(
  filePath: string,
  text: string,
  options: WriteOptions = {},
): Promise<boolean> {
  // The standby copy's write gate (write-gate.ts): off, this calls straight through.
  return gated(() => inTurn(filePath, () => writeTextFileNow(filePath, text, options)));
}

/**
 * The writes of one file run one after another, in the order they were asked: the file ends as
 * the last call's text. Two writes of a file at once used to race to their renames, which the
 * unchanged check below would have made worse (a write that only looks at the file is quicker
 * than one that writes it).
 */
const turns = new Map<string, Promise<unknown>>();

function inTurn<T>(filePath: string, write: () => Promise<T>): Promise<T> {
  const run = (turns.get(filePath) ?? Promise.resolve()).then(write, write);
  const tail = run.then(() => {}, () => {});
  turns.set(filePath, tail);
  void tail.then(() => { if (turns.get(filePath) === tail) turns.delete(filePath); });
  return run;
}

/**
 * What this process last wrote to each file through writeTextFile: the content's digest (or the
 * caller's contentKey), and the file's inode, size and mtime as that write left them.
 *
 * Why (2026-12-09): the live server wrote 89 GiB to disk in a day with its files no larger, much
 * of it the same text written to the same file again (a store saved after a change that changed
 * nothing, an export whose rows had not moved). A write of content with this digest, to a file
 * whose stamp still is that write's, would put back the bytes already there: it is left out.
 * The stamp is read from the temp file before the rename (a rename keeps the inode), so a file
 * another writer replaced or edited since never matches. Bounded: the oldest entry goes first.
 *
 * The file's mtime still moves, by a change of its metadata alone: code that reads a file's age
 * as "when it was last written" (a sweep of old files, a cache keyed on the stat, an import gated
 * on the mtime) sees what it saw when the bytes were written again. So does its mode.
 *
 * A file with more than one name (a hard-linked copy of a data home) is always written: the
 * touch would move the mtime of every name, where a write gives this name a file of its own.
 *
 * updateJsonFile does not ask this: it compares the text it read under the file's lock.
 */
const lastWritten = new Map<string, { digest: string; stamp: string }>();
const LAST_WRITTEN_MAX = 4_000;

/**
 * A digest of `text` for an unchanged check (here, and a writer with its own: history-view-snapshot.ts). Bun's own hash (64 bits, about a millisecond for
 * 10 MB) with the length beside it; SHA-1 where there is no Bun (tests on Node). Not a security
 * boundary: a clash would leave out one write of a text of the same length.
 */
export function textDigest(text: string): string {
  const bun = (globalThis as { Bun?: { hash?: (input: string) => number | bigint } }).Bun;
  if (typeof bun?.hash === 'function') return `${bun.hash(text).toString(36)}:${text.length}`;
  return crypto.createHash('sha1').update(text).digest('base64');
}

/** A file's inode, size and mtime; null when it is gone, or (`alone`) has another name too. */
async function fileStamp(filePath: string, alone = false): Promise<string | null> {
  const st = await fs.stat(filePath).catch(() => null);
  return st && !(alone && st.nlink > 1) ? `${st.ino}:${st.size}:${st.mtimeMs}` : null;
}

/** A stamp without its mtime: which file it is, and how long. */
const stampFile = (stamp: string): string => stamp.slice(0, stamp.lastIndexOf(':'));

function rememberWritten(filePath: string, digest: string, stamp: string | null): void {
  lastWritten.delete(filePath);
  if (stamp === null) return;
  lastWritten.set(filePath, { digest, stamp });
  if (lastWritten.size > LAST_WRITTEN_MAX) lastWritten.delete(lastWritten.keys().next().value as string);
}

/** Tests only: forget what was written, so the next write of each file is made. */
export function _forgetWrittenTextsForTesting(): void {
  lastWritten.clear();
}

/**
 * The write left out: `filePath` already holds the content. Its mtime moves as a write's would,
 * and it takes the mode the write asked for. `seen`: the file's stamp when it was found unchanged;
 * the touched file is remembered as holding `digest` only when it still is that file. False when
 * the file is not there to touch or was replaced meanwhile: the caller writes it.
 */
async function touchInstead(filePath: string, digest: string, seen: string, mode: number | undefined): Promise<boolean> {
  const now = new Date();
  try {
    await fs.utimes(filePath, now, now);
    if (mode !== undefined) await fs.chmod(filePath, mode);
  } catch { return false; }
  const stamp = await fileStamp(filePath);
  if (stamp === null || stampFile(seen) !== stampFile(stamp)) return false;
  rememberWritten(filePath, digest, stamp);
  return true;
}

async function writeTextFileNow(
  filePath: string,
  text: string,
  options: WriteOptions,
): Promise<boolean> {
  const digest = options.contentKey ?? textDigest(text);
  const bytes = Buffer.byteLength(text);
  if (!options.durable && !options.always) {
    const kept = lastWritten.get(filePath);
    // The stat only when the content is the one remembered: every other write costs no more than before.
    const seen = kept?.digest === digest ? await fileStamp(filePath, true) : null;
    if (seen !== null && kept!.stamp === seen && await touchInstead(filePath, digest, seen, options.mode)) {
      noteDiskWriteSkipped(bytes);
      return false;
    }
  }
  const dir = path.dirname(filePath);
  // tmp file must live in the SAME directory as the target: rename() across
  // filesystems fails with EXDEV (e.g. tmpfs /tmp → EBS data dir on Linux).
  const tmpFile = path.join(
    dir,
    `.open-walnut-${crypto.randomBytes(8).toString('hex')}.tmp`,
  );
  try {
    await fs.mkdir(dir, { recursive: true });
    // A large file mostly the same as before: its changed blocks alone, where the system can clone it.
    let changed = await writeChangedBlocks(filePath, tmpFile, text, bytes, options);
    // Gone again already (a sweep took it): written whole.
    if (changed && await fileStamp(tmpFile) === null) changed = false;
    if (changed) {
      // Written, and synced for a durable record.
    } else if (options.durable) {
      const file = await fs.open(tmpFile, 'w', options.mode);
      try {
        await file.writeFile(text, 'utf-8');
        await file.sync();
      } finally { await file.close(); }
    } else {
      await fs.writeFile(tmpFile, text, {
        encoding: 'utf-8',
        ...(options.mode === undefined ? {} : { mode: options.mode }),
      });
    }
    const stamp = await fileStamp(tmpFile);
    // The pull's rename gate (write-gate.ts): a pull moving the data repo's tree never
    // replaces this file between its own check of it and its rename.
    const release = await enterWrite();
    try {
      await fs.rename(tmpFile, filePath);
    } finally {
      release();
    }
    if (!changed) noteDiskWrite(filePath, bytes);
    rememberWritten(filePath, digest, stamp);
    if (options.mode !== undefined) await fs.chmod(filePath, options.mode);
    if (options.durable) {
      const handle = await fs.open(dir, 'r');
      try { await handle.sync(); } catch { /* a filesystem that refuses a directory fsync */ } finally { await handle.close(); }
    }
    return true;
  } catch (err) {
    lastWritten.delete(filePath);
    await fs.rm(tmpFile, { force: true }).catch(() => {});
    throw err;
  }
}

/** A file's mtime in ms, 0 when it is missing or unreadable. */
export async function fileMtimeMs(filePath: string): Promise<number> {
  return (await fs.stat(filePath).catch(() => null))?.mtimeMs ?? 0;
}

let fallbackCloneWarned = false

/**
 * Copy a fallback before handing it to a caller.
 *
 * A fallback is usually a shared object (a module-level `const EMPTY = { rows: [] }`),
 * and the normal shape inside `updateJsonFile` is "mutate what you just read". Returning
 * the fallback ITSELF made that mutation land on the shared object, so every later read
 * of any missing file with the same fallback started from the poisoned value — data from
 * one file appearing in another, for the rest of the process. The test fake in
 * `@open-walnut/plugin-api/testing` always cloned, so no test could reproduce it.
 *
 * `structuredClone` rejects a value holding a function (and a class instance would come
 * back as a plain object). A fallback like that is returned unchanged rather than turning
 * a working read into a throw; the caller keeps the old aliasing behaviour, which is the
 * lesser of the two problems.
 */
function safeClone<T>(fallback: T, filePath: string): T {
  if (fallback === null || typeof fallback !== 'object') return fallback;
  try {
    return structuredClone(fallback);
  } catch (err) {
    if (!fallbackCloneWarned) {
      fallbackCloneWarned = true;
      log.web.debug('JSON fallback could not be cloned; returned by reference', {
        filePath,
        error: err instanceof Error ? err.message : String(err),
      });
    }
    return fallback;
  }
}

/**
 * Read and parse a JSON file. Returns a COPY of the fallback if the file doesn't exist.
 * Throws on parse errors (corrupt/truncated files) to avoid silently
 * losing data — callers should handle this rather than accepting empty data.
 *
 * One exception, added after the 2026-08-22 incident: a file inside the walnut
 * data dir whose content no longer parses is SELF-HEALED from the data repo's
 * git history before the throw (see src/utils/json-conflict-recovery.ts). Two
 * data files were committed with git conflict markers in them, and every read
 * of `config/share/ui-prefs.json` then dead-ended on `Failed to parse …` — hours
 * of 500s and six crashes of a bus subscriber, while a perfectly good version of
 * the file sat one commit back. Recovery is gated to the data dir (repo config
 * files and test fixtures must keep failing loudly) and, when it cannot find a
 * valid version, the ORIGINAL parse error is thrown unchanged.
 *
 * `readErrors: 'throw'` (a copy round's leader rows, core/replication/kinds/):
 * a read that failed for any reason but a missing file throws instead of
 * answering the fallback. To a copy round the fallback reads as "no rows", and
 * a round that took a permission or too-many-open-files error for an empty
 * store would remove the host's copy of it.
 */
export async function readJsonFile<T>(filePath: string, fallback: T, options: { readErrors?: 'fallback' | 'throw' } = {}): Promise<T> {
  return (await readJsonFileAndText(filePath, fallback, options)).value;
}

/** readJsonFile, with the text it parsed: null when the value is the fallback or a self-healed copy. */
export async function readJsonFileAndText<T>(
  filePath: string, fallback: T, options: { readErrors?: 'fallback' | 'throw' } = {},
): Promise<{ value: T; text: string | null }> {
  let content: string;
  try {
    content = await fs.readFile(filePath, 'utf-8');
  } catch (err: unknown) {
    // File doesn't exist → use fallback (normal first-run case)
    if (err && typeof err === 'object' && 'code' in err && err.code === 'ENOENT') {
      return { value: safeClone(fallback, filePath), text: null };
    }
    if (options.readErrors === 'throw') throw err;
    // Permission error, etc. → log and use fallback (matches previous behavior)
    log.web.warn('non-ENOENT error reading JSON file', { filePath, error: err instanceof Error ? err.message : String(err) });
    return { value: safeClone(fallback, filePath), text: null };
  }

  noteJsonIo(filePath, true, content.length);
  // File exists and was read — parse it. If it's corrupt, throw rather than
  // silently returning the fallback (which could cause data loss on re-persist).
  try {
    return { value: JSON.parse(content) as T, text: content };
  } catch (parseErr) {
    // Empty file is treated the same as missing (can happen after truncated write)
    if (content.trim().length === 0) {
      return { value: safeClone(fallback, filePath), text: null };
    }

    // Self-heal from git history (data dir only). Never swallows the failure:
    // if nothing recoverable exists we fall through to the original error, whose
    // exact `Failed to parse …` shape callers and tests depend on.
    const healed = await selfHealDataDirJson(filePath);
    if (healed) {
      log.web.warn('corrupt JSON self-healed from git history', {
        file: filePath,
        restoredFrom: healed.restoredFrom,
        movedTo: healed.movedTo,
        parseError: parseErr instanceof Error ? parseErr.message : String(parseErr),
      });
      try {
        return { value: JSON.parse(healed.content) as T, text: null };
      } catch { /* validated before the write — fall through to the original error */ }
    }

    throw new Error(
      `Failed to parse ${filePath}: ${parseErr instanceof Error ? parseErr.message : String(parseErr)}`,
    );
  }
}

/**
 * Locked read-modify-write for a shared JSON file.
 *
 * RULE: any JSON file that can have MORE THAN ONE writer (a second server
 * process, a hook child process, a worker, or several modules) must do its
 * read→mutate→write cycle through this primitive — never a bare
 * `readJsonFile` + `writeJsonFile` pair. The unlocked pair re-persists a
 * stale in-memory snapshot and silently reverts the other writer's changes
 * (the tasks.sqlite double-writer and the 2026-08-04 cron re-fire were both
 * this exact incident class).
 *
 * Semantics: acquire the cross-process lock (`withFileLock`, mkdir-based) →
 * read a FRESH copy (fallback when missing) → `mutate(current)`. A returned
 * value is persisted; returning `undefined` means "mutated in place", so
 * `current` itself is persisted. The write goes through the atomic
 * `writeJsonFile`. Returns the persisted value. Changes that wait for the lock at the same time
 * share one write (openGroups below).
 *
 * RULE: a mutation works on the `current` it is given and never reads the file itself: the changes
 * before it in its group are in `current` and not yet on disk, so a read of its own loses them.
 *
 * A mutation that leaves the file's text as it was read writes nothing (below);
 * another text is always written, whatever this process remembers of the file.
 *
 * "FRESH copy" covers the missing-file case too: the read below hands `mutate`
 * a copy of `fallback`, never `fallback` itself, so mutating in place cannot
 * poison a shared fallback object for every later read (see `safeClone`).
 */
export function updateJsonFile<T>(
  filePath: string,
  fallback: T,
  mutate: (current: T) => T | Promise<T> | undefined | Promise<undefined>,
  /**
   * `onUnchanged`: told when the text was as read, so the file was not replaced (a reader's kept parse of it still
   * holds). `readErrors: 'throw'`: a file that is there and cannot be read refuses the change (readJsonFile).
   */
  { onUnchanged, readErrors, ...options }: Pick<WriteOptions, 'mode' | 'durable'> & { onUnchanged?: () => void; readErrors?: 'fallback' | 'throw' } = {},
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const change: JsonChange = {
      fallback, onUnchanged, reject,
      resolve: resolve as (value: unknown) => void,
      // Runs in its own caller's async context, not in that of the call that opened the group.
      mutate: AsyncResource.bind((current: unknown) => asInsideWriteGate(() => (mutate as JsonChange['mutate'])(current))),
    };
    // A change from inside another locked section passes a closed write gate, so it never joins one that waits there.
    const key = [path.resolve(filePath), options.mode, options.durable, readErrors, insideWriteGate()].join('\0');
    const open = openGroups.get(key);
    if (open) { open.push(change); return; }
    const group = [change];
    openGroups.set(key, group);
    // Closed as the file is read: a change asked for later belongs to the next group.
    const close = (): void => { if (openGroups.get(key) === group) openGroups.delete(key); };
    withFileLock(filePath, () => { close(); return applyChanges(filePath, group, options, readErrors); }).then(
      (settle) => settle(),
      (err: unknown) => { close(); for (const c of group) c.reject(err); },
    );
  });
}

interface JsonChange {
  fallback: unknown;
  mutate: (current: unknown) => unknown;
  onUnchanged?: () => void;
  resolve: (value: unknown) => void;
  reject: (err: unknown) => void;
}

/**
 * The changes that wait for a file's lock, by file and write options: they share one write.
 *
 * Why (2026-12-31): when many hosts connect at once each changes its own card, so one 160 KB file was
 * replaced 50 times within a second, 750 times an hour. Nothing else changes for a caller: its
 * mutation sees the file as the one before it left it, one that throws takes back only itself, and
 * its promise settles once the file holds its change and the lock is free.
 */
const openGroups = new Map<string, JsonChange[]>();
const GROUP_TURN_MS = 10;
/** The loop's own, taken as this module loads: a test's fake timers never hold a write back. */
const loopImmediate = globalThis.setImmediate;

/** Under the lock: the group's changes in the order they were asked, then one write. Returns what tells the callers. */
async function applyChanges(
  filePath: string, group: readonly JsonChange[], options: Pick<WriteOptions, 'mode' | 'durable'>, readErrors?: 'fallback' | 'throw',
): Promise<() => void> {
  let before: string | null = null;
  let text: string | null = null;
  const tell: Array<() => void> = [];
  const landed: JsonChange[] = [];
  let turnFrom = performance.now();
  for (const change of group) {
    // A long group of a large file gives the loop its turn between two changes.
    if (performance.now() - turnFrom > GROUP_TURN_MS) {
      await new Promise<void>((next) => { loopImmediate(next); });
      turnFrom = performance.now();
    }
    let current: unknown;
    if (text === null) {
      ({ value: current, text } = await readJsonFileAndText<unknown>(filePath, change.fallback, { readErrors }));
      before = text;
    } else {
      // Parsed again: no two callers ever hold the same objects.
      current = JSON.parse(text);
    }
    try {
      const result = await change.mutate(current);
      const next = result === undefined ? current : result;
      text = jsonFileText(next);
      landed.push(change);
      tell.push(() => change.resolve(next));
    } catch (err) {
      tell.push(() => change.reject(err));
    }
  }
  if (landed.length && text !== null) {
    // A mutation that changed nothing writes nothing (2026-12-10 on the Mac: a reflection pass rewrote
    // its node's 367 KB state about every 7 s, most of the writes the same bytes, each one a new file
    // for the file watchers and the data repo to see). The bytes are compared, never the objects.
    // The text read under the lock decides, never what writeTextFile remembers of the file.
    if (text !== before) await writeJsonText(filePath, text, { ...options, always: true });
    else { await keepUnchanged(filePath, text, options); for (const c of landed) c.onUnchanged?.(); }
  }
  return () => { for (const t of tell) t(); };
}

/**
 * The write updateJsonFile skipped still keeps what its options promise: the mode, and for a
 * durable record the bytes on disk (they may have come by a write that never synced: a pull, a
 * writer that crashed before its fsync). Neither replaces the file, so no watcher sees a change.
 */
async function keepUnchanged(filePath: string, text: string, options: { mode?: number; durable?: boolean }): Promise<void> {
  noteJsonWriteSkipped(filePath);
  noteDiskWriteSkipped(Buffer.byteLength(text));
  if (options.mode !== undefined) await fs.chmod(filePath, options.mode);
  if (options.durable) {
    const handle = await fs.open(filePath, 'r');
    try { await handle.sync(); } finally { await handle.close(); }
  }
}

/**
 * Ensure a directory exists.
 */
export async function ensureDir(dirPath: string): Promise<void> {
  await fs.mkdir(dirPath, { recursive: true });
}
