/**
 * The Mac's own checks on a queued task write (docs/plan/walnut-replica-servers-impl.md
 * section 5: a refusal is "the Mac's own answer, the one an online call would get").
 * They mirror the field rules of `PATCH /api/v1/tasks/:id` (src/web/routes/api-v1.ts)
 * and run on the drain's ONE resolved patch, inside the row's write lock, before
 * anything is written. A violation throws RefusedWrite: nothing of the record lands.
 *
 * Two normalizations the route also makes: a wait_until duration ("6h") becomes a
 * time, counted from when the write was made (the record's time, so a replay gives
 * the same time), and clearing start_date clears an end_date left without one.
 */

import { VALID_PHASES } from '../phase.js';
import { taskPatchRefusal, type TaskPatchRules } from './patch-rules-core.js';
import { PIN_TIER_POLICY, VALID_PRIORITIES, type Task } from '../types.js';
import type { FieldWrite } from './task-fields.js';
import { companionFieldRefusal } from './companion-task-fields.js';

/** A queued write the server answered with a refusal (validation, a guard), not a Walnut failure. */
export class RefusedWrite extends Error {
  /**
   * Set: a session's record that is not taken over, but whose process stays (nothing proves it had no
   * right to its task): the letter names it, and nothing asks it to end (offline-handover.ts).
   */
  readonly leavesRunning?: true;
  /** The same reason for the letter, where it names something the log must not hold (an approval's own words). */
  readonly forPerson?: string;
  constructor(message?: string, opts: { leavesRunning?: boolean; forPerson?: string } = {}) {
    super(message);
    if (opts.forPerson) this.forPerson = opts.forPerson;
    if (opts.leavesRunning) this.leavesRunning = true;
  }
}

/**
 * A best-effort record whose input is not here yet (a session the leader does not know yet: its
 * record may come with another journal). It waits apart: the records behind it drain on, it is
 * tried again on the drain's backoff, and past it given up quietly (no letter, one Walnut Health
 * row), never an error in between (offline-handover.ts applyTaken).
 */
export class WaitsApart extends Error {
  /**
   * Set: a session's own call that only its session can make again (a held close whose ships could
   * not be read: held-close-ships.ts ShipsUnknown). Past its tries that session alone is told, with
   * this mark on its entry in the drain's log, which no letter lists (letter-rules.ts).
   */
  readonly callerOnly?: string;
  /**
   * Set: the input is not here yet and may come by itself (its host answers no read yet after a
   * reconnect, a read still under way). Such a wait takes none of the record's tries; the drain
   * bounds these waits apart (offline-handover.ts waitApart).
   */
  readonly notYet?: boolean;
  /**
   * Set: a person's own change that is never given up (a queued message removed or reworded while this
   * server was away: apply-session-act.ts). Past its tries this runs, once a try, and the record waits
   * on: what it holds back on its host is let go only by its ack.
   */
  readonly untilDone?: () => Promise<void>;
  /**
   * Set (with `notYet`): past the bound of its free waits the record is not given up but applied as it is,
   * with V2Context `waitedOut` (a task whose maker or parent never came: apply-v2.ts applyTaskCreate).
   */
  readonly thenTaken?: boolean;
  constructor(message: string, opts: { notYet?: boolean; untilDone?: () => Promise<void>; thenTaken?: boolean } = {}) {
    super(message);
    if (opts.thenTaken) this.thenTaken = true;
    if (opts.notYet) this.notYet = true;
    if (opts.untilDone) this.untilDone = opts.untilDone;
  }
}

/**
 * What a replayed op's failed answer throws, in one place for every replay of the drain. Only the
 * server's own answer is a refusal (lettered, acked, the writer told it did not land). No answer
 * (`unreachable`), an answer that was lost (`lost`: a timeout, so the write may have run), or one a
 * retry may change (`retry`: a 5xx, 408, 429) is Walnut failing its own write: it is tried again
 * under the record's own call id, which meets an earlier try's writes instead of running them twice.
 * 2026-11-21: a held task_send that timed out on a busy server was lettered "refused" and its
 * session told the message did not land, though a timed-out send may have been delivered.
 */
export function replayFailure(r: { message: string; unreachable?: true; lost?: true; retry?: true }): Error {
  return r.unreachable || r.lost || r.retry ? new Error(r.message) : new RefusedWrite(r.message);
}

const STATUSES = new Set(['todo', 'in_progress', 'done']);
const DURATION_RE = /^\d+(?:\.\d+)?\s*(ms|s|m|h|d)$/i;
/** The tiers every board has (custom ones come from the registry). */
const BUILTIN_TIERS: string[] = PIN_TIER_POLICY.map((p) => p.tier as string);

/**
 * Normalize a record's fields before they are merged: a wait_until duration becomes the
 * time it named, counted from the write's own time (`fieldAt`), and a status that rides
 * with a phase gives way to it (the phase decides the status; online they were two calls).
 */
export async function normalizeQueuedFields(
  fields: Record<string, FieldWrite>, fieldAt: (w: FieldWrite) => number,
): Promise<Record<string, FieldWrite>> {
  const out: Record<string, FieldWrite> = { ...fields };
  if (out.phase && out.status) delete out.status;
  const w = out.wait_until;
  if (w && typeof w.value === 'string' && DURATION_RE.test(w.value.trim())) {
    const { parseWaitUntil } = await import('../task-wait-clock.js');
    try {
      out.wait_until = { ...w, value: parseWaitUntil(w.value, fieldAt(w)) ?? '' };
    } catch (err) {
      throw new RefusedWrite(err instanceof Error ? err.message : String(err));
    }
  }
  return out;
}

export interface PatchCheckContext {
  /** Custom tier ids on this Mac (read before the lock). */
  customTiers?: readonly string[];
  /** The plugin content check (task-manager.ts runPluginContentValidation); throws on a rejection. */
  validateContent?: (task: Task, field: string, value: string) => void;
}

/** The rule lists the route checks against (patch-rules-core.ts takes them as data). */
export function macTaskPatchRules(customTiers: readonly string[] = []): TaskPatchRules {
  return { phases: [...VALID_PHASES], statuses: [...STATUSES], priorities: VALID_PRIORITIES, tiers: [...BUILTIN_TIERS, ...customTiers] };
}

/**
 * Check the resolved patch against the row it lands on, the route's rules field by
 * field (patch-rules-core.ts, the one copy of them). Mutates `patch` for the two
 * normalizations; throws RefusedWrite otherwise.
 */
export function checkResolvedPatch(current: Readonly<Task>, patch: Record<string, unknown>, ctx: PatchCheckContext = {}): void {
  const refused = taskPatchRefusal(current as unknown as Record<string, unknown>, patch, macTaskPatchRules(ctx.customTiers), {
    ...(ctx.validateContent ? { validateContent: ctx.validateContent as unknown as (task: Record<string, unknown>, field: string, value: string) => void } : {}),
  });
  if (refused) throw new RefusedWrite(`${refused}; nothing of this write was applied`);
  // A watch or a Brief the companion wrote (companion-task-fields.ts): the online routes' own refusals.
  const companion = companionFieldRefusal(current, patch);
  if (companion) throw new RefusedWrite(`${companion}; nothing of this write was applied`);
}
