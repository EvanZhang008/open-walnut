/**
 * Which journal made a task while this server was away, read from the task's own record and the ledger.
 *
 * One place may record a task and another run it: a session's create goes to the companion that leads,
 * and the machine that runs the session journals it. Nothing orders the two drains, so what reads a
 * start (apply-session.ts, asked-starts.ts) asks here who made its task, never which host sent it.
 *
 * Who may have made a task a journal's records name: that journal itself, or the companion, the only
 * other place that writes for this server while it is away. Never a third machine: a host cannot
 * attach its session to a task another host made, nor to one of this server's own.
 */

import { WALNUT_HOME } from '../../constants.js';
import type { Task } from '../types.js';
import { isTaskOpId } from '../task-op-id.js';
import { COMPANION_HANDOVER_HOST } from '../companion-journal-drain.js';
import { isCreatedByKey } from '../task-create-key.js';
import { lookupDrained, lookupRemap, recordRemap } from './ledger.js';
import { resolveTaskId } from './apply-fields.js';

/**
 * The journal `hostKey` made the task while this server was away. A companion's create is known by what
 * the task keeps for good: the ledger forgets a row after 30 days, and a task's marks are its last 32
 * changes alone (apply-fields.ts withOp), so a busy task lost the proof within the hour.
 */
export function madeBy(hostKey: string, task: Pick<Task, 'id' | 'created_by_op' | 'applied_ops'>): boolean {
  if (!task.created_by_op) return false;
  // A keyed task is this journal's when its drain met the journal's own create, with the key itself, whoever's row it is.
  if (isCreatedByKey(task.created_by_op) && lookupRemap(hostKey, WALNUT_HOME, task.id) === task.id) return true;
  if (lookupDrained(WALNUT_HOME, task.created_by_op, hostKey)?.outcome === 'applied') return true;
  // The companion's create through its task queue (task-outbox.ts applyTaskOp) carries its own mark.
  if (hostKey !== COMPANION_HANDOVER_HOST) return false;
  if ((task.applied_ops ?? []).includes(`${COMPANION_HANDOVER_HOST}|${task.created_by_op}|1`)) return true;
  // Else by the id it minted, unless the ledger knows another machine's journal brought it.
  return isTaskOpId(task.created_by_op) && !broughtByAnother(task.created_by_op, [hostKey]);
}

/** The ledger knows a journal that brought the create `op`, and it is none of `hosts`. */
function broughtByAnother(op: string, hosts: readonly string[]): boolean {
  return lookupDrained(WALNUT_HOME, op) !== null && !hosts.some((h) => lookupDrained(WALNUT_HOME, op, h) !== null);
}

/**
 * Whose task a run of `hostKey` names: `run`, one that journal or the companion made; `other`, known to be
 * this server's own or another machine's; `unknown`, made while away by a create no record tells of any
 * more. Only `other` says the run had no right to the task: an `unknown` one never costs a session its process.
 */
export function whoseRunTask(hostKey: string, task: Pick<Task, 'id' | 'created_by_op' | 'applied_ops'>): 'run' | 'other' | 'unknown' {
  if (madeBy(hostKey, task) || madeBy(COMPANION_HANDOVER_HOST, task)) return 'run';
  const op = task.created_by_op;
  // A keyed create here (task-create-idempotency.ts), which no journal asked too.
  return !op || isCreatedByKey(op) || broughtByAnother(op, [hostKey, COMPANION_HANDOVER_HOST]) ? 'other' : 'unknown';
}

/**
 * The task here a run of `hostKey` names by the id its maker minted: under that journal's own re-mint, or
 * the companion's, which is then kept for the host's later records of the task too.
 */
export function runTaskId(hostKey: string, minted: string, remap?: Map<string, string>): string {
  const own = resolveTaskId(hostKey, minted, remap);
  // Its own create of a key met that very task (the id is kept as its own): never the companion's re-mint of it.
  if (own !== minted || hostKey === COMPANION_HANDOVER_HOST || lookupRemap(hostKey, WALNUT_HOME, minted) === minted) return own;
  const made = resolveTaskId(COMPANION_HANDOVER_HOST, minted);
  if (made === minted) return minted;
  recordRemap(hostKey, WALNUT_HOME, minted, made);
  remap?.set(minted, made);
  return made;
}

/**
 * Whether the create of a run's task was decided here already, so a task that is not here is not on its
 * way: a start's session record is named after its create (`<create op>-session`, providers/follower-entry-core.ts).
 */
export function createDecided(sessionOpId: string | undefined): boolean {
  const createOp = sessionOpId?.endsWith('-session') ? sessionOpId.slice(0, -'-session'.length) : '';
  return !!createOp && lookupDrained(WALNUT_HOME, createOp) !== null;
}
