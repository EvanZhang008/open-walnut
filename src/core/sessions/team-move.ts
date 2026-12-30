/**
 * Where each task of a team move stands (`Task.team_move` on the lead it was asked for), so a page can
 * show every member's step and why one did not move, and one that did not can be tried again alone.
 *
 * The lead's own field, not part of its `engine_switch`: a lead with no session, or already on that
 * host, has no switch, and its next one replaces it. A member's state is read from what the member
 * records of its own move (its `engine_switch`, `start_host`, the host of its conversation), whoever
 * started that move: a member tried again alone with the plain move updates the team too. Only what a
 * member does not record itself is written here: one that was left out, or refused before it was recorded.
 */
import { randomUUID } from 'node:crypto';
import { log } from '../../logging/index.js';
import { errClause } from '../../utils/format.js';
import { bus, EventNames } from '../event-bus.js';
import type { EngineSwitchState, Task } from '../types.js';
import type { TeamMoveMember, TeamMoveRecord } from './task-record-types.js';
import { normalizeHost } from '../transfer/planner.js';
import { inFlight } from './switch-flight.js';

/** A finished member stays by design: it is named, and not part of what has to arrive. */
export const FINISHED = 'finished';
const counts = (m: TeamMoveMember): boolean => !(m.state === 'skipped' && m.code === FINISHED);

/** Who a member is, without what an earlier step said of it. */
const named = (m: TeamMoveMember) => ({ taskId: m.taskId, title: m.title });

/** Member and lead → the leads whose record names it. */
const leadsOf = new Map<string, Set<string>>();
const chains = new Map<string, Promise<void>>();

function index(leadId: string, tm: TeamMoveRecord): void {
  for (const id of [leadId, ...tm.members.map((m) => m.taskId)]) leadsOf.set(id, new Set([...(leadsOf.get(id) ?? []), leadId]));
}

/** What a task's own switch says of this team's move, or null when it is about another. */
function fromSwitch(sw: EngineSwitchState | undefined, tm: Pick<TeamMoveRecord, 'host' | 'at'>): Pick<TeamMoveMember, 'state' | 'words' | 'code'> | null {
  if (!sw?.move || normalizeHost(sw.to.host) !== tm.host || sw.at < tm.at) return null;
  if (sw.state === 'pending') return sw.in_line ? { state: 'next' } : { state: 'waiting', words: 'Waits for its running turn to end' };
  if (sw.state === 'switching') return { state: 'moving' };
  if (sw.state === 'done') return { state: 'there' };
  if (sw.error === 'cancelled') return { state: 'skipped', words: 'Cancelled before it moved', code: 'cancelled' };
  return { state: 'failed', words: sw.error ?? 'It did not move', ...(sw.error_code ? { code: sw.error_code } : {}) };
}

async function stateOf(taskId: string, tm: TeamMoveRecord): Promise<Pick<TeamMoveMember, 'state' | 'words' | 'code'> | null> {
  const { getTask } = await import('../task-manager.js');
  const { taskConversation } = await import('./task-session-claim.js');
  const task = await getTask(taskId).catch(() => null);
  if (!task) return { state: 'skipped', words: 'It was deleted', code: FINISHED };
  const said = fromSwitch(task.engine_switch, tm);
  if (said) return said;
  const now = await taskConversation(taskId).catch(() => null);
  if (now) return normalizeHost(now.host) === tm.host ? { state: 'there' } : null;
  if (task.start_move?.host === tm.host) return { state: inFlight.has(taskId) ? 'moving' : 'next' };
  return task.start_host?.host === tm.host ? { state: 'there', words: 'Not started: it will start there' } : null;
}

/** Writes the record again from what each member says now. `boot`: a step only the last run would have made is over. */
function refresh(leadId: string, o: { boot?: boolean } = {}): Promise<void> {
  const run = (chains.get(leadId) ?? Promise.resolve()).then(async () => {
    const { getTask, updateTaskRaw } = await import('../task-manager.js');
    const tm = (await getTask(leadId).catch(() => null))?.team_move;
    if (!tm) return;
    const said = new Map<string, Pick<TeamMoveMember, 'state' | 'words' | 'code'> | null>();
    for (const id of [leadId, ...tm.members.map((m) => m.taskId)]) said.set(id, await stateOf(id, tm));
    await updateTaskRaw(leadId, (cur) => {
      // Built on the record as it is now: what was written of a member meanwhile stays.
      if (cur.team_move?.id !== tm.id) return null;
      const members = cur.team_move.members.map((m) => {
        const now = said.get(m.taskId);
        if (now) return { ...named(m), ...now };
        return o.boot && m.state === 'next' ? { ...m, state: 'failed' as const, words: 'Walnut restarted before its turn came: try it again', code: 'interrupted' } : m;
      });
      const next = {
        ...cur.team_move, members, total: 1 + members.filter(counts).length,
        there: (said.get(leadId)?.state === 'there' ? 1 : 0) + members.filter((m) => m.state === 'there').length,
      };
      return JSON.stringify(next) === JSON.stringify(cur.team_move) ? null : { team_move: next };
    }, { source: 'team-move', emitEvent: true });
  }).catch((err: unknown) => { log.session.warn('team move: its record could not be updated', { taskId: leadId, error: errClause(err) }); });
  chains.set(leadId, run);
  void run.then(() => { if (chains.get(leadId) === run) chains.delete(leadId); });
  return run;
}

/** Records a team move as asked. Returns its id. */
export async function startTeamMove(leadId: string, host: string, members: TeamMoveMember[], by?: string): Promise<string> {
  const { updateTaskRaw } = await import('../task-manager.js');
  const tm: TeamMoveRecord = { id: `tm-${randomUUID()}`, host, at: new Date().toISOString(), ...(by ? { by } : {}), total: 1 + members.filter(counts).length, there: 0, members };
  await updateTaskRaw(leadId, { team_move: tm }, { source: 'team-move', emitEvent: true });
  index(leadId, tm);
  await refresh(leadId);
  return tm.id;
}

/** A member's outcome it does not record itself (refused before its move was recorded). */
export async function setTeamMember(leadId: string, id: string, taskId: string, outcome: Pick<TeamMoveMember, 'state' | 'words' | 'code'>): Promise<void> {
  const { updateTaskRaw } = await import('../task-manager.js');
  await updateTaskRaw(leadId, (cur) => (cur.team_move?.id === id
    ? { team_move: { ...cur.team_move, members: cur.team_move.members.map((m) => (m.taskId === taskId ? { ...named(m), ...outcome } : m)) } } : null), { source: 'team-move', emitEvent: true });
  await refresh(leadId);
}

/** A member a boot tried to move again and could not: said on each lead whose team move waits for it. */
export async function noteMemberFailed(taskId: string, err: unknown): Promise<void> {
  const { getTask } = await import('../task-manager.js');
  const code = (err as { code?: unknown }).code;
  for (const lead of leadsOf.get(taskId) ?? []) {
    const tm = (await getTask(lead).catch(() => null))?.team_move;
    const m = tm?.members.find((x) => x.taskId === taskId);
    if (tm && m && (m.state === 'next' || m.state === 'moving')) await setTeamMember(lead, tm.id, taskId, { state: 'failed', words: err instanceof Error ? err.message : String(err), ...(typeof code === 'string' ? { code } : {}) });
  }
}

/** Whether the member still waits its turn in this team move: a cancel or a newer team move takes it out. */
export async function stillNext(leadId: string, id: string, taskId: string): Promise<boolean> {
  const { getTask } = await import('../task-manager.js');
  const tm = (await getTask(leadId).catch(() => null))?.team_move;
  return tm?.id === id && tm.members.find((m) => m.taskId === taskId)?.state === 'next';
}

/** Those not under way yet do not move; one that moves goes on, and one that arrived stays. Returns whose move was cancelled. */
export async function cancelTeamMove(leadId: string, callerSid?: string): Promise<string[]> {
  const { getTask, updateTaskRaw } = await import('../task-manager.js');
  const { cancelPendingSwitch } = await import('./engine-switch.js');
  const tm = (await getTask(leadId)).team_move;
  if (!tm) return [];
  const out: string[] = [];
  // The ones with nothing recorded of their own first, so the line that places them stops at once.
  const skipNext = () => updateTaskRaw(leadId, (cur) => {
    if (cur.team_move?.id !== tm.id) return null;
    return { team_move: { ...cur.team_move, members: cur.team_move.members.map((m) => (m.state === 'next' ? { ...named(m), state: 'skipped' as const, words: 'Cancelled before it moved', code: 'cancelled' } : m)) } };
  }, { source: 'team-move', emitEvent: true });
  await skipNext();
  for (const id of [...tm.members.map((m) => m.taskId), leadId]) {
    const member = await getTask(id).catch(() => null);
    const sw = member?.engine_switch;
    // One with no session yet that waits its turn; one being copied goes on.
    if (member?.start_move?.host === tm.host && !inFlight.has(id)) {
      await updateTaskRaw(id, (cur) => (cur.start_move?.host === tm.host && !inFlight.has(id) ? { start_move: null } : null), { source: 'team-move', emitEvent: true });
      out.push(id);
      continue;
    }
    const waits = sw?.state === 'pending' && fromSwitch(sw, tm);
    if (waits && (await cancelPendingSwitch(id, callerSid ? { callerSid } : {})).cancelled) out.push(id);
    else if (tm.members.some((m) => m.taskId === id && m.state === 'next') && !fromSwitch(sw, tm)) out.push(id);
  }
  // An update read between the two (a member's own record said `next` until it was cleared) put it back.
  await refresh(leadId);
  await skipNext();
  return out;
}

/** Follows the members' own records, and reads every team move on record once (server.ts). `boot`: this server did run them. */
export async function followTeamMoves(o: { boot: boolean }): Promise<void> {
  bus.subscribe('team-move', (event) => {
    const { task, fields } = event.data as { task?: Task; fields?: string[] };
    if (!task || !fields?.some((f) => f === 'engine_switch' || f === 'start_host' || f === 'start_move')) return;
    for (const lead of leadsOf.get(task.id) ?? []) void refresh(lead);
  }, { global: true, interest: [EventNames.TASK_UPDATED, EventNames.TASK_COMPLETED] });
  const { listTasks } = await import('../task-manager.js');
  for (const t of await listTasks({})) {
    if (!t.team_move) continue;
    index(t.id, t.team_move);
    await refresh(t.id, o);
  }
}
