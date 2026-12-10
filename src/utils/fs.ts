import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { log } from '../logging/index.js';
import { withFileLock } from './file-lock.js';
import { enterWrite, gated } from './write-gate.js';
import { selfHealDataDirJson } from './json-conflict-recovery.js';
import { noteJsonIo, noteJsonWriteSkipped } from '../core/observability/json-io.js';

/**
 * Atomically write JSON to a file (write to tmp, then rename).
 *
 * `durable`: the bytes and the rename reach the disk before this resolves
 * (fsync of the file, then of its directory), for a record a power loss must
 * not roll back (a fence that keeps a message from running twice).
 */
export async function writeJsonFile(
  filePath: string,
  data: unknown,
  options: { mode?: number; durable?: boolean } = {},
): Promise<void> {
  await writeJsonText(filePath, jsonFileText(data), options);
}

/** The text writeJsonFile writes for `data`: a caller that skips an unchanged file compares it. */
export function jsonFileText(data: unknown): string {
  return JSON.stringify(data, null, 2) + '\n';
}

/** writeJsonFile for text jsonFileText already made. */
export async function writeJsonText(
  filePath: string,
  text: string,
  options: { mode?: number; durable?: boolean } = {},
): Promise<void> {
  noteJsonIo(filePath, false, text.length);
  await writeTextFile(filePath, text, options);
}

/**
 * Atomically write text to a file (write to tmp, then rename), with the same options as
 * writeJsonFile. The tmp name is `.open-walnut-<hex>.tmp`, which the data hub's .gitignore leaves
 * out, so a crash mid-write never syncs a half file.
 */
export function writeTextFile(
  filePath: string,
  text: string,
  options: { mode?: number; durable?: boolean } = {},
): Promise<void> {
  // The standby copy's write gate (write-gate.ts): off, this calls straight through.
  return gated(() => writeTextFileNow(filePath, text, options));
}

async function writeTextFileNow(
  filePath: string,
  text: string,
  options: { mode?: number; durable?: boolean },
): Promise<void> {
  const dir = path.dirname(filePath);
  await fs.mkdir(dir, { recursive: true });

  // tmp file must live in the SAME directory as the target: rename() across
  // filesystems fails with EXDEV (e.g. tmpfs /tmp → EBS data dir on Linux).
  const tmpFile = path.join(
    dir,
    `.open-walnut-${crypto.randomBytes(8).toString('hex')}.tmp`,
  );
  try {
    if (options.durable) {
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
    // The pull's rename gate (write-gate.ts): a pull moving the data repo's tree never
    // replaces this file between its own check of it and its rename.
    const release = await enterWrite();
    try {
      await fs.rename(tmpFile, filePath);
    } finally {
      release();
    }
    if (options.mode !== undefined) await fs.chmod(filePath, options.mode);
    if (options.durable) {
      const handle = await fs.open(dir, 'r');
      try { await handle.sync(); } catch { /* a filesystem that refuses a directory fsync */ } finally { await handle.close(); }
    }
  } catch (err) {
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
async function readJsonFileAndText<T>(filePath: string, fallback: T, options: { readErrors?: 'fallback' | 'throw' } = {}): Promise<{ value: T; text: string | null }> {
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
 * `writeJsonFile`. Returns the persisted value.
 *
 * "FRESH copy" covers the missing-file case too: the read below hands `mutate`
 * a copy of `fallback`, never `fallback` itself, so mutating in place cannot
 * poison a shared fallback object for every later read (see `safeClone`).
 */
export async function updateJsonFile<T>(
  filePath: string,
  fallback: T,
  mutate: (current: T) => T | Promise<T> | undefined | Promise<undefined>,
  options: { mode?: number; durable?: boolean } = {},
): Promise<T> {
  return withFileLock(filePath, async () => {
    const { value: current, text: before } = await readJsonFileAndText<T>(filePath, fallback);
    const result = await mutate(current);
    const next = result === undefined ? current : result;
    // A mutation that changed nothing writes nothing (2026-12-10 on the Mac: a reflection pass rewrote
    // its node's 367 KB state about every 7 s, most of the writes the same bytes, each one a new file
    // for the file watchers and the data repo to see). The bytes are compared, never the objects.
    const text = jsonFileText(next);
    if (text !== before) await writeJsonText(filePath, text, options);
    else await keepUnchanged(filePath, options);
    return next;
  });
}

/**
 * The write updateJsonFile skipped still keeps what its options promise: the mode, and for a
 * durable record the bytes on disk (they may have come by a write that never synced: a pull, a
 * writer that crashed before its fsync). Neither replaces the file, so no watcher sees a change.
 */
async function keepUnchanged(filePath: string, options: { mode?: number; durable?: boolean }): Promise<void> {
  noteJsonWriteSkipped(filePath);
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
