/**
 * Trigger checks recorded together: the checks that arrive while the store's lock is busy share
 * ONE locked section (one lock cycle, one reload of the files, at most one write).
 *
 * Why: each locked section costs about 13 filesystem round trips in a row even when the files are
 * kept in memory (the lock's mkdir/claim/rename/pid file, the two stats of the reload, the release
 * and its sweep). On an idle Mac that is about 1 ms, but when the filesystem is slow (2026-12-01,
 * 12:39 on the live server: reading a small file took over 3 s) a check took seconds, checks kept
 * arriving at about 0.8 a second, and the lock's queue grew: a trigger_create waited 17 s behind
 * them and its caller was told `lost` at 10 s (three times in two days).
 *
 * The order of the lock's queue holds: a check joins the batch only while no other op has queued
 * behind it, and never once it started. So an add, an edit or a list waits behind at most one
 * batch of checks that queued before it, whatever the rate of checks.
 *
 * A batch of quiet checks whose record can wait for the routine write takes no file lock at all:
 * it holds only this process's place in the order, reads the files' stamps (and the files, when
 * another writer changed them) and records in memory; the routine write takes the lock and drops
 * the lines when the files changed meanwhile (trigger-apply.ts flushRoutineChecks). 2026-12-06,
 * the Mac: checks came about 35 a minute on an idle filesystem, each its own lock cycle, and the
 * lock directory's create, files and removal were 22% of every file event the machine made, which
 * macOS's file event daemon keeps while one of its subscribers lags (it grew past 10 GB). A batch
 * whose record must be written at once (an error, a notice, a disable) puts its records back and
 * runs again under the file lock, on what the files hold then.
 */

import type { TriggerCheckedEvent } from '../../providers/trigger-check-core.js';
import type { CronEvent, CronJob, CronServiceState } from './types.js';
import type { TriggerCheckedApplied } from './trigger-apply.js';
import { diskStampOf, ensureLoaded, keepsStore, persist } from './store.js';
import { emit, lockedInProcess, replayGuardOf } from './timer.js';
import { withFileLock } from '../../utils/file-lock.js';

/** What recording one check did in memory, and how soon the files must carry it. */
export interface CheckRecord {
  result: TriggerCheckedApplied;
  /** none: nothing changed; routine: within the routine write delay; now: before the lock is let go. */
  write: 'none' | 'routine' | 'now';
  /** Sent after the write, in order. */
  events: CronEvent[];
}

export interface CheckBatchDeps {
  /** Record one check on the loaded store, in memory only: no lock, no write. */
  record: (state: CronServiceState, event: TriggerCheckedEvent) => CheckRecord;
  /** The write of checks that may wait (trigger-apply.ts persistRecord). */
  routineWrite: (state: CronServiceState) => Promise<void>;
  /** routineWrite only arms the shared write (no write now): quiet checks need no file lock. */
  routineWaits: (state: CronServiceState) => boolean;
  /** Arm the shared write, never write (trigger-apply.ts persistRoutineCheck). */
  armRoutineWrite: (state: CronServiceState) => void;
}

interface Pending {
  event: TriggerCheckedEvent;
  resolve: (applied: TriggerCheckedApplied) => void;
  reject: (err: unknown) => void;
}

interface Batch {
  /** state.lockSeq when this batch queued: a later value means another op queued behind it. */
  seq: number;
  items: Pending[];
}

const open = new WeakMap<CronServiceState, Batch>();

/** Record `event` with the checks queued beside it; settles when their section is done. */
export function recordCheckBatched(state: CronServiceState, event: TriggerCheckedEvent, deps: CheckBatchDeps): Promise<TriggerCheckedApplied> {
  return new Promise<TriggerCheckedApplied>((resolve, reject) => {
    const batch = open.get(state);
    if (batch && batch.seq === state.lockSeq) {
      batch.items.push({ event, resolve, reject });
      return;
    }
    const next: Batch = { seq: 0, items: [{ event, resolve, reject }] };
    open.set(state, next);
    const run = lockedInProcess(state, async () => {
      // Started: a check from here on goes in the next batch.
      if (open.get(state) === next) open.delete(state);
      return await recordAll(state, next.items.map((p) => p.event), deps);
    });
    next.seq = state.lockSeq ?? 0;
    run.then(
      (results) => next.items.forEach((p, i) => {
        const r = results[i];
        if (r instanceof Error) p.reject(r);
        else p.resolve(r);
      }),
      (err) => {
        if (open.get(state) === next) open.delete(state);
        for (const p of next.items) p.reject(err);
      },
    );
  });
}

/**
 * One section for the batch. A check whose recording throws gets that error and leaves its job as
 * it found it (the others still write); a write that fails fails them all, as it would one.
 */
async function recordAll(state: CronServiceState, events: TriggerCheckedEvent[], deps: CheckBatchDeps): Promise<Array<TriggerCheckedApplied | Error>> {
  // Without the file lock only on the store as kept: a reload that reads the files may write them
  // (a migration, a relabel), and reads the two files as one pair only under the lock.
  if (events.every((e) => e.outcome === 'quiet') && deps.routineWaits(state) && keepsStore(state, await diskStampOf(state))) {
    state.keptAt = Date.now();
    const pass = recordEach(state, events, deps);
    if (!pass.now) {
      // Armed, never written here, even if the engine stopped meanwhile: the write takes the lock.
      if (pass.routine) deps.armRoutineWrite(state);
      for (const evt of pass.toSend) emit(state, evt);
      return pass.results;
    }
    // One of them must be written now: put them all back and record them under the file lock.
    pass.undo();
  }
  return await withFileLock(state.deps.storePath, async () => {
    await ensureLoaded(state, { forceReload: true, skipRecompute: true });
    const pass = recordEach(state, events, deps);
    if (pass.now) await persist(state);
    else if (pass.routine) await deps.routineWrite(state);
    for (const evt of pass.toSend) emit(state, evt);
    return pass.results;
  });
}

interface Pass {
  results: Array<TriggerCheckedApplied | Error>;
  toSend: CronEvent[];
  now: boolean;
  routine: boolean;
  /** Puts every job this pass changed back as it found it. */
  undo: () => void;
}

function recordEach(state: CronServiceState, events: TriggerCheckedEvent[], deps: CheckBatchDeps): Pass {
  const results: Array<TriggerCheckedApplied | Error> = [];
  const toSend: CronEvent[] = [];
  const undos: Array<() => void> = [];
  let now = false;
  let routine = false;
  for (const event of events) {
    const job = state.store?.jobs.find((j) => j.id === event.id);
    const undo = job ? snapshot(state, job) : undefined;
    try {
      const rec = deps.record(state, event);
      if (undo) undos.push(undo);
      results.push(rec.result);
      toSend.push(...rec.events);
      if (rec.write === 'now') now = true;
      else if (rec.write === 'routine') routine = true;
    } catch (err) {
      undo?.();
      results.push(err instanceof Error ? err : new Error(String(err)));
    }
  }
  // Latest first: each snapshot is the job as the check before it left it.
  return { results, toSend, now, routine, undo: () => { for (const u of undos.reverse()) u(); } };
}

/** Puts the job (same object, so events already gathered see it) and its replay guard back. */
function snapshot(state: CronServiceState, job: CronJob): () => void {
  const before = structuredClone(job);
  const guard = replayGuardOf(state);
  const hadGuard = guard.has(job.id);
  const guardBefore = guard.get(job.id);
  return () => {
    for (const key of Object.keys(job)) delete (job as Record<string, unknown>)[key];
    Object.assign(job, before);
    if (hadGuard) guard.set(job.id, guardBefore!);
    else guard.delete(job.id);
  };
}
