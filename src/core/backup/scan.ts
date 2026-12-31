/**
 * Data-dir scanner + manifest diff — the pure-logic half of S3 backup.
 * No S3 client here, so the quick test tier can cover it fully.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { classifyHomePath, homeEntries } from '../home-manifest/index.js';
import type { HomeEntry } from '../home-manifest/index.js';
import type { BackupDiff, BackupManifest, ManifestEntry } from './types.js';

/**
 * Folders a backup skips. Most of what they hold is rebuildable (caches, scratch) or
 * wrong to ship (git-sync's own repo history); the leader data the manifest names
 * inside them is taken anyway (TAKEN_IN_SKIPPED below), unless LEFT_OUT_BY_DESIGN
 * says why not.
 *
 * NOT reusing git-sync's .gitignore: that list also excludes things a backup
 * MUST include (auth.json, canonical sqlite DBs).
 */
export const EXCLUDED_DIRS = new Set([
  'tmp',
  'cache',
  'stt-debug',
  '.smart-env',
  '.git',
  'browser',
  // Apple Health store: personal health data never leaves the Mac (git-sync
  // ignores it too). Also keeps the health store out of the sqlite snapshots.
  'health',
  // The iPhone's place visits (src/core/places/): same rule as health.
  'places',
  // Downloaded components (src/core/components/): platform binaries, fetched again on demand.
  'components',
  // Older copies of config.yaml (src/core/config-history.ts): config.yaml itself is
  // backed up, and the backup keeps its own dated history of it.
  'config.yaml.history',
]);

/**
 * Leader-data places of the data-location manifest (src/core/home-manifest/) that no
 * backup takes, by entry id, each with why. Every other leader-data place is in every
 * backup, inside a skipped folder too: until 2026-12-18 the whole of cache/ and tmp/
 * was skipped, so the offline-merge ledger (cache/applied-ops.sqlite, about 800 MB),
 * the outward-op ledgers beside it, the voice recordings and the file history had no
 * copy anywhere. tests/core/backup/backup-coverage.test.ts fails on a leader-data place
 * that is neither taken nor named here, and on a name here the backup takes after all.
 */
export const LEFT_OUT_BY_DESIGN: Readonly<Record<string, string>> = {
  'browser-replays': 'pictures of the pages agents saw can show private pages (a DM, a mail), so they never leave this machine (browser-control/replay-store.ts)',
  'browser-replays.index': 'the steps of those replays, kept beside their pictures in browser/, which never leaves this machine',
  'data-repo': "git sync's own history of the synced files, gigabytes of packs it rewrites; every backup keeps its own history of each of those files",
  'config-history': 'config.yaml is in every backup, and the backups keep their own dated history of it',
};

const topOf = (rel: string): string => rel.split('/')[0];

/**
 * The leader-data places inside a skipped folder that a backup takes. A place named only
 * by a pattern (a family of files) is none of them: the walk would have to go through its
 * whole folder to find its files, so such a place needs a rule of its own here
 * (tests/core/backup/backup-coverage.test.ts fails on one).
 */
export const TAKEN_IN_SKIPPED: readonly HomeEntry[] = homeEntries()
  .filter((e) => e.class === 'leader-data' && e.path !== '' && !e.match && EXCLUDED_DIRS.has(topOf(e.path)) && !(e.id in LEFT_OUT_BY_DESIGN));
const TAKEN_IDS = new Set(TAKEN_IN_SKIPPED.map((e) => e.id));

const isAt = (e: HomeEntry, rel: string): boolean => rel === e.path || (e.kind === 'dir' && rel.startsWith(`${e.path}/`));

/**
 * `rel` lies in a skipped folder and the backup leaves it there: it is not one of
 * TAKEN_IN_SKIPPED, nor inside one of them that is a folder. The manifest's own match
 * decides (its most specific entry), so a write temp, a lock or a machine file inside a
 * taken folder stays out, and so does a copy beside a taken file.
 */
function skippedHere(rel: string): boolean {
  if (!EXCLUDED_DIRS.has(topOf(rel))) return false;
  if (!TAKEN_IN_SKIPPED.some((e) => isAt(e, rel))) return true;
  const entry = classifyHomePath(rel);
  return !entry || !TAKEN_IDS.has(entry.id) || !isAt(entry, rel);
}

/**
 * Whether a walk of the data dir goes into the folder `relDir`: not into a skipped folder,
 * unless a place the backup takes is it, lies inside it, or lies below it.
 */
export function backupWalksInto(relDir: string): boolean {
  if (EXCLUDED_DIRS.has(topOf(relDir))) {
    return !skippedHere(relDir) || TAKEN_IN_SKIPPED.some((e) => e.path.startsWith(`${relDir}/`));
  }
  return !isExcluded(relDir);
}

const EXCLUDED_FILE_RE = [
  /-search\.sqlite/, // rebuildable search indexes (incl. -shm/-wal side files)
  /-index\.sqlite/,
  /\.sqlite-shm$/, // WAL side files of canonical DBs — snapshots replace them
  /\.sqlite-wal$/,
  /\.sqlite$/, // canonical DBs upload as safe snapshots, never raw (see below)
  /\.lock$/,
  /(^|\/)server\.lock\.json$/, // the running server's own lock: a restored copy must not claim it
  /\.DS_Store$/,
];

/** Key prefix the sqlite snapshots ride under inside the backup. */
export const SQLITE_SNAPSHOT_PREFIX = '.sqlite-snapshots';

/**
 * Rebuildable index DBs: never worth backing up, because a reindex from the
 * canonical stores reproduces them. `search.sqlite` (the hybrid index) has no
 * prefix, so it needs its own alternative — matching only `-search` used to
 * quietly ship a multi-hundred-MB derived index in every backup.
 */
const REBUILDABLE_SQLITE_RE = /(^|\/)(search|.*-search|.*-index)\.sqlite$/;

/**
 * Canonical sqlite DBs — live-written, so raw copies can be torn mid-write.
 * Excluded from the raw scan; they re-enter the upload set as `db.backup()`
 * snapshots under SQLITE_SNAPSHOT_PREFIX (sqlite-snapshot.ts). Discovered
 * dynamically (any *.sqlite that isn't a rebuildable search/index DB) so
 * legacy/renamed DBs are never silently dropped from backups.
 */
export async function findCanonicalSqlite(root: string): Promise<string[]> {
  const found: string[] = [];
  await walkSqlite(root, '', found);
  return found.sort();
}

async function walkSqlite(root: string, rel: string, out: string[]): Promise<void> {
  const abs = rel ? path.join(root, rel) : root;
  let entries;
  try {
    entries = await fs.readdir(abs, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const childRel = rel ? `${rel}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      if (backupWalksInto(childRel)) await walkSqlite(root, childRel, out);
    } else if (entry.isFile() && backupTakes(childRel) === 'snapshot') {
      out.push(childRel);
    }
  }
}

/**
 * This machine's own backup state (local-state.ts): its writer id and run
 * lock. A restored home must not carry them, or two machines would both pass
 * as the one writer.
 */
const MACHINE_ONLY_FILES = new Set(['local/backup/machine-id', 'local/backup/run.lock']);

/**
 * The encrypted engine's secrets: the recovery key and the Drive sign-in. They
 * ride the encrypted backup (sealed by that very key), never the plaintext
 * S3 mirror.
 */
export const BACKUP_SECRETS_DIR = 'local/backup';
/** What the plaintext mirror leaves out: the backup's own secrets, the tokens that open and close pods, and messages kept for a day only. */
const PLAINTEXT_LEAVES_OUT = [BACKUP_SECRETS_DIR, 'local/pods', 'local/pod-messages'];

export function isExcluded(relPath: string): boolean {
  if (skippedHere(relPath)) return true;
  if (MACHINE_ONLY_FILES.has(relPath)) return true;
  return EXCLUDED_FILE_RE.some((re) => re.test(relPath));
}

/**
 * How a backup takes the file at `relPath` (data-dir relative): as is ('raw'), as a
 * consistent copy under SQLITE_SNAPSHOT_PREFIX ('snapshot', a canonical DB), or not at
 * all (null). The same rules scanDataDir and findCanonicalSqlite walk by, for one path;
 * the restore drill (restore-drill-checks.ts) asks it what a backup must hold.
 */
export function backupTakes(relPath: string): 'raw' | 'snapshot' | null {
  if (relPath.endsWith('.sqlite') && !REBUILDABLE_SQLITE_RE.test(relPath) && !skippedHere(relPath)) {
    return 'snapshot';
  }
  return isExcluded(relPath) ? null : 'raw';
}

export interface ScanOptions {
  /** Leave out PLAINTEXT_LEAVES_OUT (the plaintext mirror). */
  withoutBackupSecrets?: boolean;
}

/**
 * Walk the data dir and produce manifest entries for every included file.
 * Fully async (fs/promises) — never blocks the event loop.
 */
export async function scanDataDir(root: string, opts: ScanOptions = {}): Promise<ManifestEntry[]> {
  const out: ManifestEntry[] = [];
  await walk(root, '', out, opts);
  out.sort((a, b) => a.path.localeCompare(b.path));
  return out;
}

async function walk(root: string, rel: string, out: ManifestEntry[], opts: ScanOptions): Promise<void> {
  const abs = rel ? path.join(root, rel) : root;
  let entries;
  try {
    entries = await fs.readdir(abs, { withFileTypes: true });
  } catch {
    return; // dir vanished mid-scan — fine, next run picks it up
  }
  for (const entry of entries) {
    const childRel = rel ? `${rel}/${entry.name}` : entry.name;
    if (opts.withoutBackupSecrets && PLAINTEXT_LEAVES_OUT.some((d) => childRel === d || childRel.startsWith(`${d}/`))) continue;
    if (entry.isDirectory()) {
      if (backupWalksInto(childRel)) await walk(root, childRel, out, opts);
    } else if (entry.isFile() && !isExcluded(childRel)) {
      try {
        const st = await fs.stat(path.join(root, childRel));
        out.push({ path: childRel, size: st.size, mtimeMs: Math.floor(st.mtimeMs) });
      } catch {
        /* vanished between readdir and stat — skip */
      }
    }
    // symlinks skipped deliberately: nothing canonical in the data dir is a
    // symlink, and following one could escape the data dir entirely.
  }
}

/**
 * Diff a fresh scan against the previous manifest. `size + mtimeMs` is the
 * change detector — same contract `aws s3 sync` uses, cheap and good enough
 * for hourly cadence (a content-hash pass over 5GB every hour is not).
 */
export function diffAgainstManifest(
  scan: ManifestEntry[],
  previous: BackupManifest | null,
): BackupDiff {
  if (!previous) {
    return { upload: [...scan], remove: [], unchanged: [] };
  }
  const prevByPath = new Map(previous.files.map((f) => [f.path, f]));
  const upload: ManifestEntry[] = [];
  const unchanged: ManifestEntry[] = [];
  for (const entry of scan) {
    const prev = prevByPath.get(entry.path);
    if (prev && prev.size === entry.size && prev.mtimeMs === entry.mtimeMs) {
      unchanged.push(entry);
    } else {
      upload.push(entry);
    }
    prevByPath.delete(entry.path);
  }
  return { upload, remove: [...prevByPath.keys()], unchanged };
}
