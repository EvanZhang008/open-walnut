/**
 * Store persistence — adapted from moltbot/src/cron/service/store.ts
 * Simplified: no legacy migrations since this is a fresh implementation.
 *
 * Two files, split on purpose (2026-08-04 re-fire storm): cron-jobs.json holds
 * DEFINITIONS only and rides git-sync between machines; cron-state.json (same
 * dir) holds per-job RUNTIME state and is machine-local + gitignored, so a
 * git-sync echo of another box's stale nextRunAtMs can never re-fire a job
 * here. Both files are written only inside locked() (timer.ts), which holds
 * the cross-process file lock on storePath — no separate sidecar lock. Reads
 * of a kept store (keepsStore below: quiet trigger checks, lists, clock
 * placements) skip the file lock and read only the two stamps.
 *
 * A third file, cron-audit.json, holds each trigger's history of recent checks and fires
 * (checkLog, fireLog), which no run is decided by. In memory it is part of a job's state as
 * before; on disk it is apart and written seldom (CRON_AUDIT_WRITE_GAP_MS below).
 *
 * Safety: persist() creates a .backup file before writing an empty store
 * to prevent accidental data loss (e.g., a rogue DELETE sweep from tests).
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import type { CronAuditFile, CronJob, CronStoreFile, CronStateFile, CronJobState, CronServiceState, TriggerAuditEntry } from './types.js';
import { jsonFileText, readJsonFile, writeJsonText } from '../../utils/fs.js';
import { noteStoreWrite } from '../replication/store-writes.js';
import { isHostReplicaProgram } from '../server-role.js';
import { homeWritesStopped } from '../../lib/leader-clocks.js';
import { createSpacedWrites, type SpacedWrites } from '../../utils/spaced-writes.js';
import { TRIGGER_CHECK_LOG_MAX, TRIGGER_FIRE_LOG_MAX, insertAuditByTime } from './trigger-audit.js';
import { NeedsLeaderError } from '../replication/needs-leader.js';
import { recomputeNextRuns } from './jobs.js';
import { syncExecutorFields } from './executor-compat.js';
import { createTriggerLabel } from '../routines/trigger-label.js';
import { promptOf } from '../routines/trigger-push.js';

function emptyStore(): CronStoreFile {
  return { version: 2, jobs: [] };
}

function emptyStateFile(): CronStateFile {
  return { version: 1, states: {} };
}

/** Machine-local runtime-state sidecar, next to the (synced) jobs file. */
export function cronStatePath(storePath: string): string {
  return path.join(path.dirname(storePath), 'cron-state.json');
}

/** Machine-local sidecar of each trigger's history of checks and fires, next to cron-state.json. */
export function cronAuditPath(storePath: string): string {
  return path.join(path.dirname(storePath), 'cron-audit.json');
}

/**
 * The history is written at most this often, and when the engine stops.
 *
 * 2026-12-12, the live server: cron-state.json was written whole 1159 times in a day, 1.33 MB each
 * (1.5 GB, the largest file write the server named), for 267 jobs whose history was 94% of the
 * bytes (fireLog 0.9 MB, checkLog 0.35 MB), while each write changed one job's state. What must
 * reach the disk at once (a fire's mark and time, a notice clock, an error count, a run) is the
 * other 6%. Nothing reads the history from the file but this server's next start: every reader in
 * the process reads the store in memory, and the routines copy leaves it out. A crash loses at
 * most this much of it: rows of the history, never a fire, a count or a run (runLog stays in
 * cron-state.json: timer.ts counts a slot's runs in it).
 */
export const CRON_AUDIT_WRITE_GAP_MS = 10 * 60_000;

/** What of a job's state is its history: written to cron-audit.json, not to cron-state.json. */
const AUDIT_FIELDS = ['checkLog', 'fireLog'] as const;
const auditMax = (field: (typeof AUDIT_FIELDS)[number]): number => (field === 'checkLog' ? TRIGGER_CHECK_LOG_MAX : TRIGGER_FIRE_LOG_MAX);
type AuditMap = CronAuditFile['audit'];
const EMPTY_AUDIT_TEXT = auditTextOf({});

function auditTextOf(audit: AuditMap): string {
  return JSON.stringify({ version: 1, audit } satisfies CronAuditFile) + '\n';
}

const hasHistory = (job: CronJob): boolean => AUDIT_FIELDS.some((f) => job.state?.[f] !== undefined);

/** Each job's history, as `store` holds it. */
function auditOf(store: CronStoreFile): AuditMap {
  const audit: AuditMap = {};
  for (const job of store.jobs) {
    if (!hasHistory(job)) continue;
    const one: AuditMap[string] = {};
    for (const f of AUDIT_FIELDS) if (job.state[f] !== undefined) one[f] = job.state[f];
    audit[job.id] = one;
  }
  return audit;
}

/** The history a file's text holds: each job's lists that are lists. Throws on a text that is no history file. */
function parseAudit(text: string): AuditMap {
  const parsed = JSON.parse(text) as CronAuditFile | null;
  if (!parsed || parsed.version !== 1 || typeof parsed.audit !== 'object' || parsed.audit === null) throw new Error('no audit map');
  const audit: AuditMap = {};
  for (const [id, one] of Object.entries(parsed.audit)) {
    const kept: AuditMap[string] = {};
    for (const f of AUDIT_FIELDS) if (Array.isArray(one?.[f])) kept[f] = one[f];
    if (Object.keys(kept).length > 0) audit[id] = kept;
  }
  return audit;
}

/**
 * The history file's map, and what this process knows of the file from now on. A missing or
 * corrupt file is no history: it is a record of what happened, and nothing is decided by it.
 */
async function loadAuditMap(state: CronServiceState): Promise<AuditMap> {
  const file = cronAuditPath(state.deps.storePath);
  // Before the read: a write after it changes the stamp, and the next write takes its rows in.
  const stamp = await fileStamp(file);
  try {
    const text = await fs.readFile(file, 'utf8');
    const audit = parseAudit(text);
    state.audit = { text, stamp };
    return audit;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
      state.deps.log.warn('cron audit sidecar unreadable: starting with no trigger history', { error: err instanceof Error ? err.message : String(err) });
    }
    state.audit = { stamp };
    return {};
  }
}

const AUDIT = 'audit' as const;
/** What a write held back by a leader switch's stop throws: its rows wait on, and nothing is logged (one value, told apart by identity). */
const HELD_BY_SWITCH_STOP = new Error('home writes are stopped');
const auditWriters = new WeakMap<CronServiceState, SpacedWrites<typeof AUDIT>>();
/** Each engine's last write of the history, settled when it ended and its failure was logged. */
const auditWriteRuns = new WeakMap<CronServiceState, Promise<void>>();

/** The spaced writes of one engine's history file (utils/spaced-writes.ts): one write a gap, the file's own time across a restart. */
function auditWrites(state: CronServiceState): SpacedWrites<typeof AUDIT> {
  let writes = auditWriters.get(state);
  if (writes) return writes;
  const file = cronAuditPath(state.deps.storePath);
  writes = createSpacedWrites<typeof AUDIT>({
    gapMs: CRON_AUDIT_WRITE_GAP_MS,
    // A write that failed is not tried again by itself: the next ask writes, and so does the stop.
    write: () => {
      const run = writeAudit(state).catch((err: unknown) => {
        if (err !== HELD_BY_SWITCH_STOP) {
          state.deps.log.warn('cron audit sidecar not written: its rows wait for the next write', { error: err instanceof Error ? err.message : String(err) });
        }
        throw err;
      });
      auditWriteRuns.set(state, run.then(() => {}, () => {}));
      return run;
    },
    lastWrittenAt: () => fs.stat(file).then((st) => st.mtimeMs, () => undefined),
  });
  auditWriters.set(state, writes);
  return writes;
}

/**
 * Write the history as `store` holds it now, unless the file already says so.
 *
 * Outside the store's file lock on purpose: the file is written from memory only, so no change of
 * state can be lost through it, and a write that waits needs no lock cycle of its own. Another
 * process of this home may have written the file since this one read it (the server before this
 * one, whose stop came after this one's start): its rows are taken in first, never written over.
 */
async function writeAudit(state: CronServiceState): Promise<void> {
  // A host replica keeps the Mac's routines copy, which has no history.
  if (!state.store || isHostReplicaProgram()) return;
  // A leader switch's stop began (lib/leader-clocks.ts): the engine's own stop writes what waits.
  if (!state.stopped && homeWritesStopped()) throw HELD_BY_SWITCH_STOP;
  const a = (state.audit ??= {});
  const file = cronAuditPath(state.deps.storePath);
  const stamp = await fileStamp(file);
  const theirs = a.stamp !== undefined && stamp !== a.stamp && stamp !== 'none';
  if (theirs) {
    try { takeIn(state.store, parseAudit(await fs.readFile(file, 'utf8'))); } catch { /* unreadable: this process's rows replace it */ }
  }
  const text = auditTextOf(auditOf(state.store));
  // The file says so already; or nothing to say and no file that says otherwise: none is made.
  if (!theirs && (text === a.text || (a.text === undefined && text === EMPTY_AUDIT_TEXT))) return;
  await writeJsonText(file, text);
  a.text = text;
  a.stamp = await fileStamp(file);
}

/** Two rows of one fire, by the host's number for it: a run's outcome folded into one of them moved its time. */
const sameFire = (a: TriggerAuditEntry, b: TriggerAuditEntry): boolean =>
  a.outcome === 'fired' && b.outcome === 'fired' && typeof a.seq === 'number' && a.seq === b.seq && (a.epoch ?? '') === (b.epoch ?? '');

/** Rows of another process's history file that `store` lacks, each put in its place by time. */
function takeIn(store: CronStoreFile, theirs: AuditMap): void {
  for (const job of store.jobs) {
    const rows = theirs[job.id];
    if (!rows) continue;
    for (const f of AUDIT_FIELDS) {
      for (const row of rows[f] ?? []) {
        if (job.state[f]?.some((mine) => sameFire(mine, row))) continue;
        job.state[f] = insertAuditByTime(job.state[f], row, auditMax(f));
      }
    }
  }
}

/** A write of the store: the history is written now when its gap is over, else when it ends (at once on a stopped engine). */
async function askAuditWrite(state: CronServiceState): Promise<void> {
  if (!state.store || isHostReplicaProgram()) return;
  // No history yet and no file: nothing to write, and the first row is not held back by a gap.
  if (state.audit?.text === undefined && !state.store.jobs.some(hasHistory)) return;
  const writes = auditWrites(state);
  await writes.askNow(AUDIT);
  if (state.stopped) await writes.flush(AUDIT);
}

/** Write the history that waits for its gap (the engine's stop), and wait for a write under way. Never throws. */
export async function flushCronAudit(state: CronServiceState): Promise<void> {
  if (!state.store || isHostReplicaProgram()) return;
  const writes = auditWrites(state);
  writes.ask(AUDIT);
  await writes.flush(AUDIT);
}

/** The last write of the history this engine began, settled once it ended (tests wait for it); undefined before the first. */
export function cronAuditWriteRun(state: CronServiceState): Promise<void> | undefined {
  return auditWriteRuns.get(state);
}

/**
 * Load the sidecar's state map. Runtime state is recomputable, so a corrupt
 * sidecar degrades to empty rather than failing the whole load.
 */
async function loadStateMap(state: CronServiceState): Promise<Record<string, CronJobState>> {
  try {
    const file = await readJsonFile<CronStateFile>(cronStatePath(state.deps.storePath), emptyStateFile());
    if (file && typeof file.states === 'object' && file.states !== null) return file.states;
  } catch (err) {
    state.deps.log.warn('cron state sidecar corrupted — starting with empty runtime state', {
      error: err instanceof Error ? err.message : String(err),
    });
  }
  return {};
}

/**
 * A forced reload reads the files again at least this often even when their stamp held: one more
 * net under a change the stamp could miss (a writer outside the lock in the instant after our own
 * write, with the very size we wrote). Such a write could be lost as before this cache, when an
 * op wrote over it between its read and its write.
 */
export const CRON_REREAD_MAX_MS = 30_000;

/** One file's identity and version: inode, size, mtime, ctime; 'none' when it is missing. */
async function fileStamp(p: string): Promise<string> {
  try {
    const s = await fs.stat(p);
    return `${s.ino}:${s.size}:${s.mtimeMs}:${s.ctimeMs}`;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return 'none';
    return `error:${Math.random()}`; // never matches: read the file
  }
}

/** Both files' stamps, the jobs file's first. */
export async function diskStampOf(state: CronServiceState): Promise<string> {
  const [jobs, sidecar] = await Promise.all([fileStamp(state.deps.storePath), fileStamp(cronStatePath(state.deps.storePath))]);
  return `${jobs}|${sidecar}`;
}

/** The next forced reload reads the files (an op threw: memory may hold a change never written). */
export function forgetDiskStamp(state: CronServiceState): void {
  state.disk = undefined;
  // The op that threw may have half-changed `store`: the routine records waiting with it go too
  // (at most ROUTINE_WRITE_DELAY_MS of check lines), as the reload below drops the rest. The
  // history it holds stays (ensureLoaded): rows of what happened, which no reload reads back.
  state.routineWriteDue = false;
}

/**
 * Load the store, or with `forceReload` load it again under the lock.
 *
 * A forced reload keeps the store in memory when both files still carry the stamp they had when
 * this process last read or wrote them (2026-11-21, the live server: every op forced a reload, so
 * the two files were read and parsed about 5 times a second, 6.5 GB of JSON text in 10 minutes,
 * the largest source of the server's garbage). Any other writer (a second process, git-sync, the
 * routines copy) changes the stamp, so the reload reads what it wrote, as before.
 */
/** A forced reload with the files at `stamp` keeps the store in memory: no read, no write. */
export function keepsStore(state: CronServiceState, stamp: string): boolean {
  return Boolean(state.store && state.disk && stamp === state.disk.stamp
    && (Date.now() - state.disk.readAt < CRON_REREAD_MAX_MS || state.routineWriteDue));
}

export async function ensureLoaded(
  state: CronServiceState,
  opts?: { forceReload?: boolean; skipRecompute?: boolean },
): Promise<void> {
  if (state.store && !opts?.forceReload) return;
  // Taken before any read: a write after it changes the stamp, so the next reload reads again.
  const stamp = await diskStampOf(state);
  // The stamp held: keep the store. Past CRON_REREAD_MAX_MS it is read again anyway, except while
  // routine check lines wait in it (persistRoutineCheck): their write is due within
  // ROUTINE_WRITE_DELAY_MS and goes over the files just as a write before this read would, and
  // the first reload after it reads them. Writing them here instead was a second write clock
  // beside that one (2026-11-25, the live server: the 1.1 MB sidecar about 5 times a minute
  // where one clock alone makes 2).
  if (keepsStore(state, stamp)) {
    state.keptAt = Date.now();
    if (!opts?.skipRecompute) recomputeNextRuns(state);
    return;
  }
  // About to read the files another writer changed (its write wins, as it did over our store
  // before): what routine checks left waiting goes with this store (a few seconds of check lines,
  // never a fire or a count).
  state.routineWriteDue = false;

  let loaded: CronStoreFile;
  try {
    loaded = await readJsonFile<CronStoreFile>(state.deps.storePath, emptyStore());
  } catch (err) {
    // File exists but is corrupt — try to recover from backup
    const backupPath = state.deps.storePath.replace(/\.json$/, '.backup.json');
    state.deps.log.error('cron store corrupted, attempting backup recovery', {
      error: err instanceof Error ? err.message : String(err),
      backupPath,
    });
    try {
      loaded = await readJsonFile<CronStoreFile>(backupPath, emptyStore());
      if (loaded.jobs.length > 0) {
        state.deps.log.info('recovered cron jobs from backup', { jobCount: loaded.jobs.length });
      }
    } catch {
      state.deps.log.error('backup recovery also failed, starting with empty store');
      loaded = emptyStore();
    }
  }
  const stateMap = await loadStateMap(state);
  // The history: what this process holds (newer than its file while a write waits for its gap, and
  // kept through a reload of the two files another writer changed), else the file.
  const auditMap = state.store ? auditOf(state.store) : await loadAuditMap(state);

  let dirty = false;
  let historyMoves = false;
  // Attach runtime state from the sidecar + migrate action payloads to initProcessor
  for (const job of loaded.jobs) {
    const hadEmbeddedState = !!job.state && typeof job.state === 'object';
    const sidecarState = stateMap[job.id];
    if (sidecarState && typeof sidecarState === 'object') {
      // Sidecar is authoritative — an embedded state here is an old binary's
      // (possibly stale, possibly echoed-back) write; strip it on persist.
      job.state = sidecarState;
      if (hadEmbeddedState) dirty = true;
    } else if (hadEmbeddedState) {
      // Legacy embedded state in cron-jobs.json (pre-sidecar file, or written
      // by an old binary on another box) — seed the sidecar from it and strip
      // it from the jobs file on the persist below.
      dirty = true;
    } else {
      // No sidecar entry and no legacy embedded state (fresh job / stripped file)
      job.state = {};
    }
    // A state that came with its history is an older build's file (it wrote both together, and
    // its rows are newer than the history file's): kept, and moved out by the persist below.
    const kept = auditMap[job.id];
    for (const f of AUDIT_FIELDS) {
      // (A host replica writes nothing here: the copy round replaces its files.)
      if (job.state[f] !== undefined) historyMoves ||= !isHostReplicaProgram();
      else if (kept?.[f] !== undefined) job.state[f] = kept[f];
    }
    // Migrate legacy action payload → initProcessor
    const p = job.payload as Record<string, unknown>;
    if (p && p.kind === 'action' && typeof p.actionId === 'string') {
      (job as Record<string, unknown>).initProcessor = {
        actionId: p.actionId,
        ...(p.params ? { params: p.params } : {}),
        ...(p.targetAgent ? { targetAgent: p.targetAgent } : {}),
        ...(p.targetAgentModel ? { targetAgentModel: p.targetAgentModel } : {}),
        ...(typeof p.timeoutSeconds === 'number' ? { timeoutSeconds: p.timeoutSeconds } : {}),
      };
      job.payload = { kind: 'agentTurn', message: '(init processor output)' };
      job.sessionTarget = 'isolated';
      dirty = true;
    }
    // Migrate job-level targetAgent/targetAgentModel → initProcessor (older schema)
    const jobRaw = job as Record<string, unknown>;
    if (job.initProcessor && typeof jobRaw.targetAgent === 'string' && !job.initProcessor.targetAgent) {
      job.initProcessor.targetAgent = jobRaw.targetAgent as string;
      if (typeof jobRaw.targetAgentModel === 'string') {
        job.initProcessor.targetAgentModel = jobRaw.targetAgentModel;
      }
      delete jobRaw.targetAgent;
      delete jobRaw.targetAgentModel;
      dirty = true;
    }
    // v1 → v2: ensure every job carries an executor (lossless — legacy
    // sessionTarget/payload are kept and stay in sync). Idempotent: a v2 job
    // whose fields already agree is left untouched.
    if (syncExecutorFields(job)) {
      dirty = true;
    }
    // A trigger named with its prompt's opening before labels gets its label (trigger-label.ts).
    // A host replica keeps the Mac's rows: the copy round brings the Mac's relabel.
    if (!isHostReplicaProgram() && relabelTrigger(job)) {
      dirty = true;
    }
  }
  if (loaded.version !== 2 || historyMoves) dirty = true;
  state.store = { version: 2, jobs: loaded.jobs ?? [] };
  state.keptAt = Date.now();
  if (dirty) {
    state.disk = { stamp, readAt: Date.now() };
    await persist(state);
    // With the state file that no longer holds it: never a gap in which neither file does.
    if (historyMoves) await flushCronAudit(state);
  } else {
    // The texts this store writes as: a persist that changes nothing in a file leaves it as it is
    // (2026-11-22: without them, the first write after each 30 s reread rewrote cron-jobs.json).
    state.disk = { stamp, readAt: Date.now(), ...storeTexts(state.store) };
  }

  if (!opts?.skipRecompute) {
    recomputeNextRuns(state);
  }
}

const triggerLabels = createTriggerLabel();

/**
 * Give a trigger whose name is its prompt's opening a short label instead
 * (2026-11-06: "The session-cookie-watch check fired. Never print cookie..."
 * read as news on a task's waiting line). True when it changed the job.
 * Idempotent: a label is never the prompt's opening, so a second load keeps it.
 */
export function relabelTrigger(job: CronJob): boolean {
  if (!job.check || typeof job.name !== 'string') return false;
  const prompt = promptOf(job);
  if (!triggerLabels.isFromPrompt(job.name, prompt)) return false;
  const label = triggerLabels.label({ name: job.name, description: job.description, prompt, run: job.check.run });
  if (label === job.name) return false;
  job.name = label;
  return true;
}

/**
 * Persist the cron store to disk.
 *
 * Writes two files: cron-jobs.json with `state` STRIPPED from every job
 * (definitions only — this file git-syncs), and the cron-state.json sidecar
 * with the runtime state map (machine-local). States for job ids no longer in
 * the store are dropped, so the sidecar cannot grow without bound.
 *
 * Safety net: if we're about to write an empty store but the file on disk
 * has jobs, create a .backup copy first. This protects against accidental
 * mass-deletion (e.g., a test suite sweeping all jobs via REST API).
 */
export async function persist(state: CronServiceState): Promise<void> {
  // On a host replica cron-jobs.json and cron-state.json are the Mac's routines
  // copy (replication/kinds/routines-follower.ts): only the copy round writes
  // them. The engine there is registered but never started, and a list that
  // recomputed a next run would rewrite the copy away from the Mac's rows.
  if (isHostReplicaProgram()) throw new NeedsLeaderError('routine_writes_need_mac');
  if (!state.store) return;
  // This write carries what routine checks left waiting (trigger-apply.ts persistRoutineCheck), so
  // their delay starts again from it: a check after it waits its full ROUTINE_WRITE_DELAY_MS
  // instead of riding a timer an earlier check armed (a fire, an edit and that timer were each
  // a write a few seconds apart).
  state.routineWriteDue = false;
  if (state.routineWriteTimer) clearTimeout(state.routineWriteTimer);
  state.routineWriteTimer = undefined;

  // Before overwriting with 0 jobs, check if the on-disk file has jobs
  if (state.store.jobs.length === 0) {
    try {
      const onDisk = await readJsonFile<CronStoreFile>(state.deps.storePath, emptyStore());
      if (onDisk.jobs && onDisk.jobs.length > 0) {
        const backupPath = state.deps.storePath.replace(/\.json$/, '.backup.json');
        await fs.copyFile(state.deps.storePath, backupPath);
        state.deps.log.warn('cron store going from non-empty to empty — backup saved', {
          previousJobCount: onDisk.jobs.length,
          backupPath,
        });
      }
    } catch {
      // Best-effort backup — don't let it block the persist
    }
  }

  // The one write point, so no path (a create, an edit, a replay, one added later) stores a prompt's opening as a name.
  for (const job of state.store.jobs) {
    relabelTrigger(job);
    // A trigger's last fire is state (user-status-sync.ts reads it to tell a spent trigger): kept
    // beside the history's row of it, which is written later and can be lost.
    const firedAt = job.state?.fireLog?.find((e) => e.outcome === 'fired')?.atMs;
    if (typeof firedAt === 'number' && firedAt > (job.state.lastFiredAtMs ?? -Infinity)) job.state.lastFiredAtMs = firedAt;
  }
  const { jobsText, stateText } = storeTexts(state.store);
  // A file whose text is what this process last read or wrote, and that nobody wrote since, is
  // left as it is: most writes change only the runtime state, and the jobs file rides git-sync.
  const prior = state.disk && await diskStampOf(state) === state.disk.stamp ? state.disk : undefined;
  const writeJobs = prior?.jobsText !== jobsText;
  const writeState = prior?.stateText !== stateText;
  try {
    if (writeJobs) await writeJsonText(state.deps.storePath, jobsText);
    if (writeState) await writeJsonText(cronStatePath(state.deps.storePath), stateText);
  } catch (err) {
    forgetDiskStamp(state);
    throw err;
  }
  // Stamped after the write, under the lock: the next reload keeps this store. A file written
  // here whose size is not what was just written changed again in between (a writer outside the
  // lock): no stamp, so the next reload reads it.
  const stamp = await diskStampOf(state);
  const sizes = stamp.split('|').map((one) => Number(one.split(':')[1]));
  const sizesHold = (!writeJobs || sizes[0] === Buffer.byteLength(jobsText)) && (!writeState || sizes[1] === Buffer.byteLength(stateText));
  state.disk = sizesHold ? { stamp, readAt: prior?.readAt ?? Date.now(), jobsText, stateText } : undefined;
  state.keptAt = Date.now();
  // The routines copy kind's watch (replication/store-writes.ts): this is the one write point. A
  // persist that wrote neither file changed nothing that kind copies.
  if (writeJobs || writeState) noteStoreWrite('routines');
  await askAuditWrite(state);
}

/**
 * The two files' texts for `store`: definitions only (indented, git-synced), and the runtime
 * states without each job's history (cron-audit.json holds it: writeAudit).
 */
function storeTexts(store: CronStoreFile): { jobsText: string; stateText: string } {
  const states: Record<string, CronJobState> = {};
  const jobsWithoutState = store.jobs.map((job) => {
    const { checkLog: _checkLog, fireLog: _fireLog, ...runtime } = job.state ?? {};
    states[job.id] = runtime;
    const { state: _state, ...definition } = job;
    return definition;
  });
  return {
    jobsText: jsonFileText({ ...store, jobs: jobsWithoutState }),
    // Compact: the sidecar is machine-local (never synced, never read by a person) and written on
    // every trigger check, about once a second on the Mac; indenting made it 40% larger.
    stateText: JSON.stringify({ version: 1, states } satisfies CronStateFile) + '\n',
  };
}

export function warnIfDisabled(state: CronServiceState, action: string): void {
  if (state.deps.cronEnabled) return;
  if (state.warnedDisabled) return;
  state.warnedDisabled = true;
  state.deps.log.warn('cron scheduler disabled; jobs will not run automatically', {
    enabled: false,
    action,
    storePath: state.deps.storePath,
  });
}
