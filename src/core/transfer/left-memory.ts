/**
 * The memory Claude Code kept for a task's old folder, brought to where the task runs now when its move left it:
 *
 *   - the old host could not be reached: it comes with the files left there, when that host answers
 *     (fetch-left-work.ts, of the session marked `workLeft`);
 *   - an older Walnut moved the task and did not find the memory, or left it (a worktree, a repository's subfolder, a
 *     plain folder): `bringMissedMemory` looks once per move, at the next connect of either host
 *     (`engine_switch.records.memoryLate` says when).
 *
 * The task's session may run and write its own notes meanwhile, so no file there is changed: a note of the same name,
 * the index (MEMORY.md) too, is put beside it and the session is told to merge. The old host's stay as they are.
 */
import { log } from '../../logging/index.js';
import { errClause } from '../../utils/format.js';
import type { EngineSwitchState, SessionRecord, Task } from '../types.js';
import { oneAtATime } from '../../lib/one-at-a-time.js';
import { homeWritesStopped } from '../../lib/leader-clocks.js';
import { interruptedByShutdown } from '../server-stopping.js';
import { bringFolderMemory } from './engine-records.js';
import type { EngineRecordsCarry } from './carry-types.js';
import { normalizeHost } from './planner.js';

type Brought = Pick<EngineRecordsCarry, 'memory' | 'missed'>;

/** One name for all tries of one move, so a note put beside another is not put there twice. */
const moveIdOf = (e: EngineSwitchState): string => `xf-${e.id.replace(/^es-/, '')}`;

/** Null: this move takes no such memory along (another engine, or not wanted here). */
async function bring(old: SessionRecord, now: SessionRecord, t: Task, moveId: string): Promise<Brought | null> {
  const { carryRecordsWanted, continuesTranscript } = await import('../sessions/engine-switch-records.js');
  const { resolveEngine } = await import('../agents/engine-registry.js');
  if (!old.cwd || !now.cwd || !continuesTranscript(old.engine, resolveEngine(now.engine)) || !await carryRecordsWanted(undefined)) return null;
  const from = normalizeHost(old.host);
  // Walnut's own worktree is removed some days after the task left it: its repository is on the record.
  const sourceRepo = t.workspace && normalizeHost(t.workspace.host) === from ? t.workspace.source_repo : undefined;
  const once = () => bringFolderMemory({
    sessionId: old.claudeSessionId, sourceHost: from, targetHost: normalizeHost(now.host), sourceCwd: old.cwd!, targetCwd: now.cwd!, moveId,
    ...(sourceRepo ? { sourceRepo } : {}),
  });
  let b = await once();
  // A note that did not come is tried again at once: those that did are the same by then. One that never can (too large) is named.
  if (b.memory?.verified === false) b = await once();
  if (b.memory?.verified === false && (b.memory.placed || !await linked(from, normalizeHost(now.host)))) throw new Error(b.missed.join(' ') || 'a note did not come whole');
  return b;
}

const linked = async (...hosts: string[]): Promise<boolean> => {
  const { getConnectedDaemonConnection } = await import('../../providers/daemon-connection.js');
  return hosts.every((h) => !!getConnectedDaemonConnection(h));
};

const NAMED_MAX = 20;

function words(b: Brought): string {
  const m = b.memory;
  const beside = (m?.beside ?? []).map((p) => p.slice(m!.dir.length + 1));
  const missed = b.missed.slice(0, NAMED_MAX).join(' ');
  if (!m?.files) return missed;
  return `Claude Code's memory of the folder this task ran in before it moved here had stayed on the old host. It is now in this folder's memory, ${m.dir} (${m.placed + m.same} of ${m.files} file(s)); nothing that was there was changed.`
    + (beside.length ? ` These differ from a file of the same name there, so they are beside it: ${beside.slice(0, NAMED_MAX).join(', ')}${beside.length > NAMED_MAX ? `, and ${beside.length - NAMED_MAX} more (*.from-*)` : ''}. Take over what is still true, the index (MEMORY.md) too: only what it lists is read when a session starts.` : '')
    + (missed ? ` ${missed}` : '');
}

/** The session reads it with its next message: it changes nothing in the turn it is in. */
export async function tellMemory(to: SessionRecord, taskId: string, body: string): Promise<void> {
  const { buildWalnutMessage } = await import('../peers/walnut-message-tag.js');
  const { deliverToSession } = await import('../sessions/session-send-core.js');
  const text = buildWalnutMessage({ kind: 'notification', attrs: { from: 'Walnut', 'about-task': taskId, outcome: 'moved', note: 'automated Walnut status notice' }, body });
  await deliverToSession(to, { busText: text, enqueueText: text, source: 'walnut-notify', taskId });
}

/**
 * What `old`'s folder holds, to the folder `now` runs in, once for a move: the session is told, then the move's record says
 * it was looked for (a stop in between tells it once more, never not at all). Throws when that is not settled:
 * bringMissedMemory looks again at the next connect. Null: settled before.
 */
function settle(old: SessionRecord, now: SessionRecord, taskId: string): Promise<'brought' | 'nothing' | null> {
  return oneAtATime(`left-memory:${taskId}`, async () => {
    // Read here: another look may have settled it while this one waited.
    const { getTask } = await import('../task-manager.js');
    const t = await getTask(taskId);
    // A task that moved on since has another move on its record; this one's is then the session's own mark (workLeft).
    const last = t.engine_switch;
    const e = last?.from_session_id === old.claudeSessionId ? last : undefined;
    if (e?.records?.memoryLate) return null;
    const b = await bring(old, now, t, e ? moveIdOf(e) : `xf-${old.claudeSessionId}`);
    const files = b?.memory?.files ?? 0;
    // One told that it stays, and is brought, hears why it does not come.
    if (b && (files || (b.missed.length && (!e || e.from_host_lost)))) await tellMemory(now, t.id, words(b));
    if (e) await (await import('../sessions/engine-switch-records.js')).noteMemoryLooked(t.id, e.id, b?.memory);
    log.session.info('left memory: looked at once more after a move', {
      taskId: t.id, from: old.host, to: now.host, placed: b?.memory?.placed ?? 0, same: b?.memory?.same ?? 0, beside: b?.memory?.beside?.length ?? 0, missed: b?.missed.length ?? 0,
    });
    return files ? 'brought' : 'nothing';
  });
}

/** For fetch-left-work.ts, of a session a move off a lost host left. */
export async function bringMemory(old: SessionRecord, now: SessionRecord, taskId: string): Promise<void> { await settle(old, now, taskId); }

/** A done move that carried no memory, or only what the standby's copy of a lost host had, and was not looked at since. */
function owed(t: Task, host: string): boolean {
  const e = t.engine_switch;
  if (!e?.move || e.state !== 'done' || !e.from_session_id || t.phase === 'COMPLETE') return false;
  if (e.records?.memoryLate || (e.records?.memory && !e.from_host_lost)) return false;
  return normalizeHost(e.from_host) === host || normalizeHost(e.to.host) === host;
}

const running = new Set<string>();

/** Bring what the moves from or to `host` left. Never throws; a host that does not answer is asked again at its next connect. */
export async function bringMissedMemory(host: string): Promise<Record<string, 'brought' | 'nothing' | 'later'>> {
  const out: Record<string, 'brought' | 'nothing' | 'later'> = {};
  try {
    const { carryRecordsWanted } = await import('../sessions/engine-switch-records.js');
    if (homeWritesStopped() || !await carryRecordsWanted(undefined)) return out;
    const { taskStoreSnapshot } = await import('../task-manager.js');
    // One at a time: they copy over the same links.
    for (const t of (await taskStoreSnapshot()).filter((x) => owed(x, host))) {
      if (homeWritesStopped()) return out;
      if (running.has(t.id)) continue;
      running.add(t.id);
      try { out[t.id] = await bringOne(t); } catch (err) {
        if (interruptedByShutdown(err)) return out;
        out[t.id] = 'later';
        log.session.warn('left memory: it was not brought; it is tried again when one of the hosts connects', { taskId: t.id, host, error: errClause(err) });
      } finally { running.delete(t.id); }
    }
  } catch (err) {
    if (!interruptedByShutdown(err)) log.session.warn('left memory: a host connected and what moves had left could not be looked up', { host, error: errClause(err) });
  }
  return out;
}

async function bringOne(t: Task): Promise<'brought' | 'nothing' | 'later'> {
  const e = t.engine_switch!;
  const [from, to] = [normalizeHost(e.from_host), normalizeHost(e.to.host)];
  const { revokedWhy } = await import('../session-channel/revoked-hosts.js');
  const { taskConversation } = await import('../sessions/task-session-claim.js');
  const { isSwitching } = await import('../sessions/switch-flight.js');
  const { getSessionByClaudeId } = await import('../session-tracker.js');
  if (!await linked(from, to) || revokedWhy(from, 'Nothing was brought') || revokedWhy(to, 'Nothing was brought')) return 'later';
  const now = await taskConversation(t.id);
  // It moved on since: only the move it stands on is looked at.
  if (!now || isSwitching(t.id) || normalizeHost(now.host) !== to) return 'later';
  const row = await getSessionByClaudeId(e.from_session_id!);
  // What the lost host held comes with the rest of the work left there.
  if (row?.workLeft) return 'later';
  // Its row went since: the move's own record still names it and its folder.
  const old = row ? { ...row, host: from, cwd: row.cwd ?? e.from_cwd } : { claudeSessionId: e.from_session_id!, host: from, cwd: e.from_cwd } as SessionRecord;
  return await settle(old, now, t.id) ?? 'nothing';
}
