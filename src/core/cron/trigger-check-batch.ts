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
 */

import type { TriggerCheckedEvent } from '../../providers/trigger-check-core.js';
import type { CronEvent, CronJob, CronServiceState } from './types.js';
import type { TriggerCheckedApplied } from './trigger-apply.js';
import { ensureLoaded, persist } from './store.js';
import { emit, locked, replayGuardOf } from './timer.js';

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
    const run = locked(state, async () => {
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
 * One locked section for the batch. A check whose recording throws gets that error and leaves its
 * job as it found it (the others still write); a write that fails fails them all, as it would one.
 */
async function recordAll(state: CronServiceState, events: TriggerCheckedEvent[], deps: CheckBatchDeps): Promise<Array<TriggerCheckedApplied | Error>> {
  await ensureLoaded(state, { forceReload: true, skipRecompute: true });
  const results: Array<TriggerCheckedApplied | Error> = [];
  const toSend: CronEvent[] = [];
  let now = false;
  let routine = false;
  for (const event of events) {
    const job = state.store?.jobs.find((j) => j.id === event.id);
    const undo = job ? snapshot(state, job) : undefined;
    try {
      const rec = deps.record(state, event);
      results.push(rec.result);
      toSend.push(...rec.events);
      if (rec.write === 'now') now = true;
      else if (rec.write === 'routine') routine = true;
    } catch (err) {
      undo?.();
      results.push(err instanceof Error ? err : new Error(String(err)));
    }
  }
  if (now) await persist(state);
  else if (routine) await deps.routineWrite(state);
  for (const evt of toSend) emit(state, evt);
  return results;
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
