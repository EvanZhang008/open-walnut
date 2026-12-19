import path from 'node:path';
import { ensureDir } from '../utils/fs.js';
import {
  WALNUT_HOME,
  TASKS_DIR,
  ARCHIVE_DIR,
  MEMORY_DIR,
  SYNC_DIR,
  REPOS_MEMORY_DIR,
  REPOSITORIES_DIR,
  RECORDINGS_DIR,
  TMP_DIR,
  CONFIG_SHARE_DIR,
  COMMANDS_DIR,
  GLOBAL_SKILLS_DIR,
  SESSION_STREAMS_DIR,
  IMAGES_DIR,
  REMOTE_IMAGES_DIR,
  MEMORY_FILE,
  LEGACY_MEMORY_FILE,
} from '../constants.js';
import fsp from 'node:fs/promises';
import fs from 'node:fs';
import { ensureMemoryFile } from './memory-file.js';
import { notesRoot } from './notes/note-paths.js';
import { seedConfigDefaults } from './config-manager.js';
import { sweepOrphanAtomicTmpFiles } from './tmp-sweep.js';
import { sweepPluginTmpOrphans } from './plugins/plugin-file-area.js';
import { log } from '../logging/index.js';

/**
 * One-time migration: MEMORY.md moved from WALNUT_HOME root into memory/
 * (2026-07 memory/skill/history unification). Move the old file if the new
 * location doesn't exist yet; leave a copy-free move so git-sync sees a rename.
 */
async function migrateLegacyMemoryFile(): Promise<void> {
  try {
    if (fs.existsSync(LEGACY_MEMORY_FILE) && !fs.existsSync(MEMORY_FILE)) {
      await fsp.rename(LEGACY_MEMORY_FILE, MEMORY_FILE);
      log.memory.info('Migrated MEMORY.md into memory/ folder', { from: LEGACY_MEMORY_FILE, to: MEMORY_FILE });
    }
  } catch (err) {
    log.memory.warn('MEMORY.md migration failed (will retry next start)', {
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

/** A catch handler that swallows EEXIST and nothing else. */
function onlyExists(err: unknown): void {
  if ((err as NodeJS.ErrnoException)?.code !== 'EEXIST') throw err;
}

/**
 * Ensure the full ~/.open-walnut/ directory structure exists.
 * Called early in startServer() so first-run works on a fresh machine.
 */
export async function initDirectories(): Promise<void> {
  await ensureDir(WALNUT_HOME);
  await ensureDir(TASKS_DIR);
  await ensureDir(ARCHIVE_DIR);
  await ensureDir(MEMORY_DIR);
  await ensureDir(SYNC_DIR);
  // memory/sessions/, memory/daily/ and memory/compaction/ are the old in-process
  // agent's logs: whatever still writes one makes its own dir, and an empty dir made
  // at every boot was only clutter in the memory tree (2026-10-31 cleanup).
  // memory/projects/ retired (2026-07 unification) — knowledge lives under skills/.
  // Do NOT ensureDir it: PROJECTS_DIR and PROJECTS_MEMORY_DIR are the SAME path
  // (memory/projects), so recreating it here resurrected the legacy tree on every
  // boot after the full migration deleted it. TOPICS_DIR is retired for the same reason.
  await ensureDir(REPOS_MEMORY_DIR);
  await ensureDir(notesRoot());
  // PARA scaffolding (Areas/Projects/Resources/Archive) retired 2026-08 — the
  // vault is topic-first now (see notes/CLAUDE.md routing table). Recreating
  // them here resurrected empty PARA dirs on every boot after the migration.
  await ensureDir(REPOSITORIES_DIR);
  // tmp/ is the ONE sanctioned home for app-generated scratch (gitignored).
  // Created before anything that writes into it (RECORDINGS_DIR lives inside).
  await ensureDir(TMP_DIR);
  await ensureDir(RECORDINGS_DIR);
  // config/share/ is tmp/'s opposite: cross-device user preferences, tracked in
  // git on purpose (ui-prefs.json, stt-vocab.txt). Machine-local config
  // (config.yaml — credentials, hosts, binary paths) stays at the root, ignored.
  await ensureDir(CONFIG_SHARE_DIR);
  await ensureDir(COMMANDS_DIR);
  await ensureDir(GLOBAL_SKILLS_DIR);
  await ensureDir(SESSION_STREAMS_DIR);
  // A link to the kept pictures whose target is gone makes mkdir fail with EEXIST: the server's start
  // (keepSentFolders, core/kept-sent-files.ts) makes the target again, so only that one never stops
  // a boot. Any other error (a full disk, no permission) is still one.
  await ensureDir(IMAGES_DIR).catch(onlyExists);
  await ensureDir(REMOTE_IMAGES_DIR).catch(onlyExists);
  await migrateLegacyMemoryFile();
  ensureMemoryFile();
  await seedConfigDefaults();
  // Fire-and-forget: clear atomic-write orphans left by a crashed/killed write.
  // Never awaited (a slow disk must not delay boot) and never throws — see
  // tmp-sweep.ts for why these repeatedly broke the auto-commit loop.
  void sweepOrphanAtomicTmpFiles();
  // Same: plugin scratch (tmp/plugins/<id>/) past the longest TTL a manifest may ask for,
  // including that of a plugin no longer installed. A running plugin sweeps its own sooner.
  void sweepPluginTmpOrphans();
}
