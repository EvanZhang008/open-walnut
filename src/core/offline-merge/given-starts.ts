/**
 * The starts of this Mac's own tasks the cloud companion gave to one machine while this Mac was away
 * (leader/start-given.ts): one row per task, from the companion's `start-given` record until that machine's
 * journal was read after it.
 *
 * What a grant says here:
 *   - that machine may have started the task, so no start of it runs here before its journal was read
 *     (companion-start-wait.ts), however long that takes: only a person's Start now goes past it;
 *   - a session of the task in that machine's journal is the task's own (apply-session.ts). One that comes
 *     with no grant waits for it, and is never ended;
 *   - while it is open, the companion is told its copy of the task is behind (replication/copy-behind.ts), so a
 *     Mac that read the companion and left again before it read the machine gets no second grant.
 *
 * It is over once that machine's session of the task is adopted, or its journal was read to its end since the
 * grant was known here and holds no record of the task. A machine that keeps no journal, or is switched off in
 * the settings, is not waited for; the grant stays, so once it is on again its journal is waited for and the session
 * it made is taken over.
 *
 * Kept in the ledger's file (ledger.ts), so a restart waits on.
 */
import { log } from '../../logging/index.js';
import { COMPANION_HANDOVER_HOST } from '../companion-journal-drain.js';
import { resolveTaskId } from './apply-fields.js';
import type { V2Context, V2Record } from './apply-v2.js';
import { dropGivenStart, journalNamesOf, readGivenStarts, saveGivenStart } from './ledger.js';
import { journalLeft, journalReadAt, keepsNoJournalNow, readJournalSoon } from './journals-read.js';
import { RefusedWrite } from './patch-check.js';

interface Grant { host: string; at: number }
/** By task; null: not read from the file yet. */
let grants: Map<string, Grant> | null = null;
function all(): Map<string, Grant> {
  try {
    return grants ??= new Map(readGivenStarts().map((g) => [g.taskId, { host: g.host, at: g.at }]));
  } catch (err) {
    // A file that cannot be read holds no start of anything back: it is read again at the next look.
    log.session.warn('the starts given to other machines could not be read', { error: err instanceof Error ? err.message : String(err) });
    return new Map();
  }
}

/** One `start-given` record of the companion's journal. Written down before it is acked: a failed write is a retry. */
export function applyStartGiven(ctx: V2Context, record: V2Record): void {
  const host = typeof record.host === 'string' ? record.host.trim() : '';
  const taskId = typeof record.taskId === 'string' ? resolveTaskId(ctx.hostKey, record.taskId, ctx.remap) : '';
  if (ctx.hostKey !== COMPANION_HANDOVER_HOST) throw new RefusedWrite('a start given to a machine, from a journal that gives none');
  if (!host || !taskId) throw new RefusedWrite('a start given to a machine without its task or its name');
  const at = Date.now();
  saveGivenStart(taskId, host, at);
  all().set(taskId, { host, at });
  ctx.result.replayed++;
  log.session.info('offline handover: a start of the leader\'s own task was given to a machine while the leader was away; that machine\'s journal is read before the task starts here', { taskId, host });
}

/** The task was given to the machine whose journal goes by `hostKey`. */
export function givenToHost(taskId: string, hostKey: string): boolean {
  const g = all().get(taskId);
  return !!g && journalNamesOf(hostKey).includes(g.host);
}

/** That machine's session of the task is here: nothing of the grant is waited for any more. */
export function givenStartTaken(taskId: string, hostKey: string): void {
  if (givenToHost(taskId, hostKey)) drop(taskId);
}

function drop(taskId: string): void {
  // A row that cannot be removed is looked at again after a restart, and is over then too.
  try { dropGivenStart(taskId); } catch (err) { log.session.warn('a start given to a machine is over; its row was not removed', { taskId, error: err instanceof Error ? err.message : String(err) }); }
  all().delete(taskId);
}

/** The machine that may still hold a start of the task, or null. */
export async function openGrant(taskId: string): Promise<string | null> {
  const g = all().get(taskId);
  // Nothing of a machine with no journal is waited for now: the row stays, and counts from when it is on again.
  if (!g || await keepsNoJournalNow(g.host)) return null;
  const read = journalNamesOf(g.host).some((n) => journalReadAt(n) > g.at);
  if (!read || await journalLeft(g.host, taskId)) return g.host;
  drop(taskId);
  return null;
}

/** The tasks a machine may still hold a start of. */
export async function tasksGivenAway(): Promise<string[]> {
  const ids = [...all().keys()];
  const open = await Promise.all(ids.map(openGrant));
  return ids.filter((_, i) => open[i] !== null);
}

/** Ask every such machine for its journal: the companion's just said what was given (`read`: what waits is looked at again). */
export function readGivenMachines(read: (host: string) => void): void {
  for (const [taskId, { host }] of all()) readJournalSoon(host, taskId, () => read(host));
}

/** Tests only: as after a restart. */
export function _resetGivenStartsForTesting(): void { grants = null; }
