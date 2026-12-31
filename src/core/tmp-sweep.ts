/**
 * Orphan atomic-write temp-file sweeper.
 *
 * writeJsonFile() (src/utils/fs.ts) writes `.open-walnut-<hex>.tmp` NEXT TO the
 * target file and then renames it — the tmp file must share the directory or the
 * rename crosses filesystems and fails with EXDEV. If the process dies between
 * the write and the rename (SIGKILL, OOM, machine starvation), the `.tmp` is
 * orphaned in a DATA directory.
 *
 * Why that matters beyond a stray file: the 30s auto-save runs `git add -A`, so
 * an orphan gets staged, and if the next tick's write deletes it mid-`add` the
 * commit dies with `fatal: unable to stat 'sync/.open-walnut-<hex>.tmp'` — which
 * wedges the whole auto-commit loop until a human intervenes. An orphan is also
 * a full copy of its target file, so if the target holds secrets, staging the
 * orphan can commit them in plaintext.
 *
 * Design constraints:
 *  - FIXED directory list, non-recursive. WALNUT_HOME contains notes/ (a whole
 *    Obsidian vault) and plugin-stores/ (git clones with node_modules), so a
 *    recursive scan on every boot would be tens of thousands of stats. The list
 *    is exactly the set of directories writeJsonFile() targets.
 *  - Age gate (1h): a `.tmp` younger than that may belong to an IN-FLIGHT write
 *    in another process (a hook child, the other server). Deleting it would make
 *    that writer's rename fail and lose the data it was persisting.
 *  - The rest of the data home is walked by sweepWriteTemps below, not at boot: with the
 *    task-dir sweep's rounds, one folder at a time (home-limits.ts).
 *  - Never throws. Best-effort cleanup must not be able to break boot, so every
 *    directory and every unlink is individually guarded.
 */

import fsp from 'node:fs/promises';
import path from 'node:path';
import {
  WALNUT_HOME,
  SYNC_DIR,
  TASKS_DIR,
  MEMORY_DIR,
  DAILY_DIR,
  CONVERSATIONS_DIR,
  PROJECTION_CACHE_DIR,
  TRANSCRIPT_CACHE_DIR,
  HISTORY_CACHE_DIR,
  TASK_QUEUE_DIR,
} from '../constants.js';
import { setAwakeTimeout } from '../lib/awake-deadline.js';
import { log } from '../logging/index.js';
import { unlinkUnchanged, type Removed } from '../lib/folder-limit.js';

/** Exactly the shape writeJsonFile() produces: `.open-walnut-<hex>.tmp`. */
const ORPHAN_RE = /^\.open-walnut-[0-9a-f]+\.tmp$/;

/** The one form every writer in this source uses today: 8 random bytes in hex. */
const WRITE_TEMP_RE = /^\.open-walnut-[0-9a-f]{16}\.tmp$/;

/** Younger than this may be an in-flight write by another process — leave it. */
const MIN_AGE_MS = 60 * 60 * 1000;

/**
 * The directories writeJsonFile() targets. Non-recursive, deliberately explicit:
 * adding a new JSON store means adding its directory here.
 *
 * sessions/ and sessions/transcripts/ are spelled out rather than imported
 * because SESSIONS_DIR in constants.ts points at memory/sessions (a DIFFERENT
 * directory); the session projection and its transcripts live at
 * WALNUT_HOME/sessions (see src/core/session-projection.ts).
 *
 * Computed per call, not at module load, so a test that redirects WALNUT_HOME
 * still gets swept paths under its own tmp home.
 */
function sweepDirs(): string[] {
  return [
    WALNUT_HOME,
    SYNC_DIR,
    path.join(WALNUT_HOME, 'sessions'),
    path.join(WALNUT_HOME, 'sessions', 'transcripts'),
    TASKS_DIR,
    path.join(TASKS_DIR, 'outbox'),
    CONVERSATIONS_DIR,
    MEMORY_DIR,
    DAILY_DIR,
    // Projection cache (Phase 3) — gitignored, but a crashed rename still
    // leaves an orphan the read path never cleans up.
    PROJECTION_CACHE_DIR,
    TRANSCRIPT_CACHE_DIR,
    HISTORY_CACHE_DIR,
    // Offline task-op queue (Phase 4) — same story: gitignored, but a torn
    // write leaves a .tmp the flush loop skips forever.
    TASK_QUEUE_DIR,
  ];
}

/**
 * Delete orphaned atomic-write temp files older than MIN_AGE_MS.
 * Resolves with the paths removed. Never rejects.
 */
export async function sweepOrphanAtomicTmpFiles(): Promise<string[]> {
  const removed: string[] = [];
  const cutoff = Date.now() - MIN_AGE_MS;

  for (const dir of sweepDirs()) {
    try {
      const entries = await fsp.readdir(dir, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isFile() || !ORPHAN_RE.test(entry.name)) continue;
        const full = path.join(dir, entry.name);
        try {
          const st = await fsp.stat(full);
          if (st.mtimeMs > cutoff) continue; // possibly an in-flight write
          await fsp.unlink(full);
          removed.push(full);
        } catch {
          // Raced with the real writer's rename, or no permission — either way
          // the file is not ours to clean up.
        }
      }
    } catch {
      // Directory missing (fresh install) or unreadable — skip it.
    }
  }

  if (removed.length > 0) {
    log.web.info('swept orphaned atomic-write temp files', {
      count: removed.length,
      files: removed.slice(0, 10),
    });
  }
  return removed;
}

/** Folders no writer of ours writes through a temp: a repository's own store and installed packages. */
const NOT_WALKED = new Set(['.git', 'node_modules']);

/** How long a temp found old is left once more, in awake time: a save takes seconds. */
const LOOK_AGAIN_MS = 5 * 60_000;

/**
 * The same orphans anywhere under the data home, by one rule instead of a list of folders: a
 * regular file of exactly the writers' name, over an hour old, and unchanged after a second wait.
 * Its age alone would not do: a save waiting for its rename while the machine slept is as old.
 * Never through a link or onto another disk (a notes folder linked in, a mounted share). A folder
 * that cannot be read is skipped. `stop` is asked before each folder and before anything goes.
 */
export async function sweepWriteTemps(home = WALNUT_HOME, o: { now?: number; againMs?: number; stop?: () => boolean } = {}): Promise<Removed> {
  const out: Removed = { files: 0, bytes: 0 };
  const now = o.now ?? Date.now(), stop = o.stop ?? (() => false);
  const disk = (await fsp.stat(home).catch(() => null))?.dev; // the home itself may be a link
  const old: Array<{ file: string; mtimeMs: number; size: number }> = [];
  const folders = [home];
  for (let dir = folders.pop(); dir !== undefined; dir = folders.pop()) {
    if (stop()) return out;
    if (dir !== home && (await fsp.lstat(dir).catch(() => null))?.dev !== disk) continue;
    const entries = await fsp.readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const e of entries) {
      const file = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (!NOT_WALKED.has(e.name)) folders.push(file);
      } else if (e.isFile() && WRITE_TEMP_RE.test(e.name)) {
        const st = await fsp.lstat(file).catch(() => null);
        if (st && now - st.mtimeMs > MIN_AGE_MS) old.push({ file, mtimeMs: st.mtimeMs, size: st.size });
      }
    }
  }
  if (old.length === 0) return out;
  await new Promise<void>((resolve) => { setAwakeTimeout(resolve, o.againMs ?? LOOK_AGAIN_MS, { wallCeiling: false }); });
  for (const t of old) {
    if (stop()) return out;
    if (!(await unlinkUnchanged(t.file, t.mtimeMs))) continue;
    out.files++;
    out.bytes += t.size;
  }
  return out;
}
