/**
 * CronService — thin facade wrapping ops, adapted from moltbot/src/cron/service.ts
 *
 * The class holds internal state and delegates to pure-function operations.
 * Consumers interact with this class; they never touch state or ops directly.
 */

import type {
  CronJob,
  CronJobCreate,
  CronJobPatch,
  CronServiceDeps,
  CronServiceState,
  CronStatusSummary,
  TriggerAuditEntry,
} from './types.js';
import * as ops from './ops.js';
import { flushCronAudit } from './store.js';
import {
  applyTriggerChecked,
  forgetTriggerTold,
  flushRoutineChecks,
  applyTriggerFired,
  type ApplyFiredOptions,
  type DeliverAt,
  type DeliverResult,
  type TriggerCheckedApplied,
  type TriggerFiredApplied,
} from './trigger-apply.js';
import type { TriggerCheckedEvent, TriggerFiredEvent } from '../../providers/trigger-check-core.js';
import {
  placeClocks, releaseOrphanClocks, revertClocks, settleClocks, takeBackStranded,
  type ClockPlacement, type ClockReply, type PlaceClocksOptions,
} from './clock-handover.js';

function createCronServiceState(deps: CronServiceDeps): CronServiceState {
  return {
    deps: { ...deps, nowMs: deps.nowMs ?? (() => Date.now()) },
    store: null,
    timer: null,
    running: false,
    op: Promise.resolve(),
    warnedDisabled: false,
    replayGuard: new Map(),
  };
}

export class CronService {
  private readonly state: CronServiceState;

  constructor(deps: CronServiceDeps) {
    this.state = createCronServiceState(deps);
  }

  async start(): Promise<void> {
    await ops.start(this.state);
  }

  /** The promise settles once the routine checks still waiting are written (trigger-apply.ts persistRoutineCheck). */
  stop(): Promise<void> {
    return ops.stop(this.state);
  }

  async status(): Promise<CronStatusSummary> {
    return await ops.status(this.state);
  }

  async list(opts?: { includeDisabled?: boolean; recompute?: boolean }): Promise<CronJob[]> {
    return await ops.list(this.state, opts);
  }

  /** The jobs as last read or written, without the store's lock (ops.listKept). */
  async listKept(opts?: { includeDisabled?: boolean; maxAgeMs?: number }): Promise<CronJob[]> {
    return await ops.listKept(this.state, opts);
  }

  /** `opts.id`: a trigger a host created while this server was away keeps the id it gave it. */
  async add(input: CronJobCreate, opts?: { id?: string }): Promise<CronJob> {
    return await ops.add(this.state, input, opts);
  }

  async update(id: string, patch: CronJobPatch, opts?: { expectedRevision?: string }): Promise<CronJob> {
    return await ops.update(this.state, id, patch, opts);
  }

  /** Several patches, one lock and one write (ops.updateMany); an entry that fails is answered with its error. */
  async updateMany(
    entries: ReadonlyArray<{ id: string; patch: CronJobPatch; opts?: { expectedRevision?: string } }>,
  ): Promise<ops.UpdateManyResult[]> {
    return await ops.updateMany(this.state, entries);
  }

  async remove(id: string): Promise<{ ok: boolean; removed: boolean }> {
    return await ops.remove(this.state, id);
  }

  async toggle(id: string): Promise<CronJob> {
    return await ops.toggle(this.state, id);
  }

  /** `opts.catchUpMs`: a forced run made for this missed slot (run-log.ts). */
  async run(id: string, mode?: 'due' | 'force', opts?: { catchUpMs?: number }) {
    return await ops.run(this.state, id, mode, opts);
  }

  /** Set missed slots aside, or record the ones the owner was told about (run-log.ts). */
  async markMissed(id: string, mark: { dismiss?: number[]; told?: number[] }): Promise<CronJob | null> {
    return await ops.markMissed(this.state, id, mark);
  }

  /**
   * wake: add counted events to a routine's counter. The subscription that feeds
   * this lives in the routines layer (core/routines/wake-events.ts) — the engine
   * only owns the number and whether it reached the threshold.
   */
  async bumpWake(id: string, n: number): Promise<ops.WakeBumpResult | null> {
    return await ops.bumpWake(this.state, id, n);
  }

  /**
   * Record how a run ENDED — learned after the dispatch returned, by whoever
   * watched the session it started (Inbox Triage's runs.ts is the first).
   * Merges into the fire row naming `ref` (the run's task id, which the dispatch
   * summary carries), or appends one when the run left none.
   */
  async recordRunOutcome(id: string, entry: TriggerAuditEntry, ref: string): Promise<boolean> {
    return await ops.recordRunOutcome(this.state, id, entry, ref);
  }

  /** Fires held while their task moved are in `sessionId`'s queue now (core/session-queue-transit.ts). */
  async settleHeldFires(messageIds: readonly string[], sessionId: string): Promise<number> {
    return await ops.settleHeldFires(this.state, messageIds, sessionId);
  }

  /** How the turn that took one fire ended (routines/trigger-answers.ts): set on that fire's row. */
  async recordFireAnswer(id: string, fire: { epoch?: string; seq: number }, answer: 'ack' | 'words', ackNote = false) {
    const { recordFireAnswer } = await import('./trigger-fire-answer.js');
    return await recordFireAnswer(this.state, id, fire, answer, ackNote);
  }

  /** Boot repair of `session` routine targets (routines/target-repair.ts). */
  async applyTargetRepairs(repairs: Array<{ id: string; from: string; retarget?: string; disable?: string }>): Promise<string[]> {
    return await ops.applyTargetRepairs(this.state, repairs);
  }

  /** A run whose session never started, learned after its dispatch (routines/run-start.ts). */
  async recordRunStartFailure(id: string, input: { runAtMs: number; error: string; ref: string; sessionId?: string }): Promise<boolean> {
    return await ops.recordRunStartFailure(this.state, id, input);
  }

  /**
   * walnut-trigger: fold a daemon's `trigger.checked` / `trigger.fired` event
   * into this store. Only the store bookkeeping lives here; the routines layer
   * (core/routines/trigger-events.ts) owns the envelope, the executor call, the
   * notification and the ack.
   */
  async applyTriggerChecked(event: TriggerCheckedEvent): Promise<TriggerCheckedApplied> {
    return await applyTriggerChecked(this.state, event);
  }

  /** Notices of these triggers' state were dropped unread: the next one is told (trigger-apply.ts). */
  async forgetTriggerTold(ids: readonly string[], what: 'unreadable' | 'machineFault'): Promise<void> {
    await forgetTriggerTold(this.state, ids, what);
  }

  /**
   * Write what waits for a later write: the routine checks' shared write (trigger-apply.ts
   * persistRoutineCheck) and the triggers' history (store.ts flushCronAudit).
   */
  async flushRoutineChecks(): Promise<void> {
    await flushRoutineChecks(this.state);
    await flushCronAudit(this.state);
  }

  async applyTriggerFired(
    events: TriggerFiredEvent | readonly TriggerFiredEvent[],
    deliver: (job: CronJob, fires: TriggerFiredEvent[], at: DeliverAt) => Promise<DeliverResult>,
    opts: ApplyFiredOptions = {},
  ): Promise<TriggerFiredApplied> {
    return await applyTriggerFired(this.state, events, deliver, opts);
  }

  /**
   * Clock routines (clock-routine-v1, cron/clock-handover.ts): which clocks a
   * host's daemon holds for the push about to go out, and the daemon's answer.
   */
  async placeClocks(host: string, opts: PlaceClocksOptions): Promise<ClockPlacement> {
    return await placeClocks(this.state, host, opts);
  }

  async settleClocks(host: string, reply: ClockReply): Promise<string[]> {
    return await settleClocks(this.state, host, reply);
  }

  async revertClocks(host: string, handed: readonly string[]): Promise<void> {
    await revertClocks(this.state, host, handed);
  }

  async releaseOrphanClocks(knownHosts: ReadonlySet<string> | null): Promise<string[]> {
    return await releaseOrphanClocks(this.state, knownHosts);
  }

  async takeBackStranded(host: string, ids: readonly string[]): Promise<string[]> {
    return await takeBackStranded(this.state, host, ids);
  }

  /**
   * Expose the injected deps so the routines executor registry can reuse the
   * same closures (notification/announce/isolated-run) without re-wiring them.
   */
  getDeps(): CronServiceState['deps'] {
    return this.state.deps;
  }
}
