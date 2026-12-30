/**
 * A switch or move this server's own stop cut short is paused, never failed (2026-11-12: three
 * task moves from this Mac died 1 to 2 s after a deploy began, recorded as "Walnut is not
 * connected to this Mac right now.", and each had to be asked for again).
 *
 * engine-switch.ts's fail() asks pauseForRestart first, and its restore() only lets go of a
 * start that did not confirm, so no failure path of a switch can miss it. While this server is
 * stopping (server-stopping.ts) nothing is put back: restoring the old session would hand its
 * held messages to a server going down. The switch stays `switching`, which the claim already
 * wrote, so a stop too hard for this write still leaves it there; `error` and `interrupted` say
 * what happened and what the run had reached. The next boot (engine-switch-watch.ts,
 * resumeEngineSwitches) stops a start that never confirmed, makes the old session the task's
 * session again and runs the switch from the start. Each step a second run repeats is safe to
 * repeat: retiring archives again and stops a CLI already stopped, a pack starts its folder over,
 * a staged copy at offset 0 starts over, and a piece of the work the cut run set up on the target
 * (or was setting up) is kept, or has this run's pack set up in it, never made again beside it
 * (transfer/task-work.ts, `done` and `inDoubt`).
 */
import type { EngineSwitchInterrupted, EngineSwitchState, SessionRecord } from '../types.js';
import { thisMachine } from '../own-machine.js';
import type { MovedPiece } from '../transfer/task-work.js';
import { log } from '../../logging/index.js';
import { engineCaps, resolveEngine } from '../agents/engine-registry.js';
import { LOCAL_HOST, normalizeHost } from '../transfer/planner.js';
import { interruptedByShutdown, isServerStopping, serverStopNote, serverStopWords } from '../server-stopping.js';

/** What a run had reached when it stopped: what it set up, what it was setting up, a start not confirmed. */
export interface SwitchProgress {
  applied: MovedPiece[];
  /** By destination: a piece whose set-up was asked for and not answered yet. */
  applying: Map<string, { kind: string; source: string; dest: string }>;
  start?: { session_id?: string; since: string };
  /** The start failed, and the session it made could not be confirmed stopped. */
  mayRun?: boolean;
}

export function newSwitchProgress(): SwitchProgress {
  return { applied: [], applying: new Map() };
}

/** The words the task keeps (and the caller gets) for a switch a server stop cut short. */
export function restartPauseText(sw: Pick<EngineSwitchState, 'move' | 'to'>): string {
  const host = normalizeHost(sw.to.host);
  const what = sw.move ? `the move to ${host === LOCAL_HOST ? thisMachine() : host}` : `the switch to ${engineCaps(sw.to.engine).displayName}`;
  return `The Walnut server restarted${serverStopNote()} while ${what} ran. Nothing was lost: the task's work and conversation `
    + `are where they were, and ${what} runs again by itself once Walnut is back up. There is no need to ask for it again.`;
}

/** What the next run starts from: the earlier cut runs' record with this run's on top. */
export function mergedProgress(prior: Pick<EngineSwitchInterrupted, 'applied' | 'in_doubt'> & Partial<EngineSwitchInterrupted> | undefined, progress: SwitchProgress | undefined): Pick<EngineSwitchInterrupted, 'applied' | 'in_doubt' | 'unconfirmed_start'> {
  const applied = new Map<string, MovedPiece>();
  for (const p of [...(prior?.applied ?? []), ...(progress?.applied ?? [])]) if (p.applied) applied.set(p.dest, p);
  const doubt = new Map<string, { kind: string; source: string; dest: string }>();
  for (const d of [...(prior?.in_doubt ?? []), ...(progress?.applying.values() ?? [])]) doubt.set(d.dest, d);
  // Set up after all: no longer in doubt.
  for (const dest of applied.keys()) doubt.delete(dest);
  const start = progress?.start ?? prior?.unconfirmed_start;
  return {
    ...(applied.size ? { applied: [...applied.values()] } : {}),
    ...(doubt.size ? { in_doubt: [...doubt.values()] } : {}),
    ...(start ? { unconfirmed_start: start } : {}),
  };
}

/**
 * When `err` came from this server's stop: record the switch as cut short (still `switching`,
 * with what its run reached) and answer the plain words for it. Null for any other failure.
 */
export async function pauseForRestart(taskId: string, state: EngineSwitchState, err: unknown, progress?: SwitchProgress, oldStopped?: boolean): Promise<string | null> {
  if (!interruptedByShutdown(err)) return null;
  const text = restartPauseText(state);
  const cause = err instanceof Error ? err.message : String(err);
  try {
    const { updateTaskRaw } = await import('../task-manager.js');
    await updateTaskRaw(taskId, (cur) => {
      const sw = cur.engine_switch;
      // Never over a newer switch, or one a person cancelled meanwhile.
      if (!sw || sw.id !== state.id || sw.state !== 'switching') return null;
      return {
        engine_switch: {
          ...sw, error: text,
          // The run had stopped the old session and put it back: kept for whoever reads how the move ended (old_stopped).
          ...(oldStopped ? { old_stopped: true } : {}),
          interrupted: { at: new Date().toISOString(), by: serverStopWords(), cause: cause.slice(0, 500), ...mergedProgress(sw.interrupted, progress) },
        },
      };
    }, { source: 'engine-switch', emitEvent: true });
  } catch (writeErr) {
    // The store may already be closing: the claim's `switching` still brings the switch back at boot.
    log.session.warn('engine switch: the restart note was not written; the switch still runs again at boot', {
      taskId, switchId: state.id, error: writeErr instanceof Error ? writeErr.message : String(writeErr),
    });
  }
  log.session.warn('engine switch: this server\'s stop cut it short; it runs again after the next boot', {
    taskId, switchId: state.id, move: !!state.move, to: state.to.host, applied: progress?.applied.length ?? 0,
    inDoubt: progress?.applying.size ?? 0, unconfirmedStart: progress?.start?.session_id, cause,
  });
  return text;
}

/**
 * At boot, before a cut switch runs again: whether the session the task holds now is the switch's
 * new one, by its record's own word (2026-11-12 review: the cut run's detach can fail silently
 * while the store closes, so the task may still hold a start that never confirmed).
 */
export function tookOver(rec: Pick<SessionRecord, 'engineSwitch' | 'resumedBySwitch'> | null | undefined, sw: Pick<EngineSwitchState, 'from_session_id'>): boolean {
  return rec?.engineSwitch?.fromSessionId === sw.from_session_id || rec?.resumedBySwitch?.fromSessionId === sw.from_session_id;
}

/**
 * Stop, through their owners, the sessions a cut switch started that never confirmed: the one it
 * named, the one the task holds now when that never took over, and any other of the task started
 * since the start was asked for, linked to it still or already let go of (detached). Each is let go
 * of by the task. Null when all are stopped; else why
 * one may still run (then the switch must not run again: two CLIs would share the work).
 */
export async function endUnconfirmedStarts(taskId: string, sw: EngineSwitchState, holding?: string, onLost?: (sid: string) => void): Promise<string | null> {
  const { endReplacedSession } = await import('./replaced-session.js');
  const { giveUpUnansweredStart } = await import('../../providers/host-handover.js');
  for (const rec of await unconfirmedStarts(taskId, sw, holding)) {
    const sid = rec.claudeSessionId;
    try {
      // One its host never answered is this server's to end: a host's own session can be ended only by that host.
      await giveUpUnansweredStart(sid);
      // Let go of on a lost host: it ends only once that host is back.
      if ((await endReplacedSession(rec, { taskId })).hostLost) onLost?.(sid);
    } catch (err) {
      return err instanceof Error ? err.message : String(err);
    }
    await letGoOfStart(taskId, sid, sw);
    log.session.info('engine switch: a start the restart cut off is stopped before the switch runs again', { taskId, sessionId: sid });
  }
  return null;
}

/**
 * The wait for those stops is over and a host still has not confirmed: each is let go of by the task with its stop
 * owed to its host (session-stop.ts owe), so the old session may be the task's again, and asked for again in the
 * background until that host confirms. False when one could not be let go of; `last`: let go of it all the same.
 */
export async function oweUnconfirmedStarts(taskId: string, sw: EngineSwitchState, why: string, everyMs: number, last = false): Promise<boolean> {
  const [{ sessionStops }, { judgedByHost }, { takeStartBack }] = await Promise.all([
    import('./session-stop.js'), import('./session-row-owner.js'), import('../../providers/host-handover.js')]);
  for (const rec of await unconfirmedStarts(taskId, sw)) {
    const sid = rec.claudeSessionId;
    // One its host runs and judges is this server's from here: what it owes is written on a row that keeps it, over a
    // restart too, and that host's later word on it is refused.
    if (judgedByHost(rec)) await takeStartBack(sid, rec.host!, true);
    if (!await sessionStops.owe(sid, { by: 'walnut', why: 'start_failed' }, why) && !last) return false;
    await letGoOfStart(taskId, sid, sw);
    void askOwedStop(taskId, rec, everyMs);
  }
  return true;
}

/**
 * The task lets go of a start that is over: marked as a session a switch left, then unlinked. The mark is this server's
 * to write on a host's own row too (session-row-owner.ts), and the next start there carries it (start-task-rows.ts):
 * without it that host's store still counts the session as the task's, and the task's next session there takes no message.
 */
async function letGoOfStart(taskId: string, sid: string, sw: EngineSwitchState): Promise<void> {
  const [{ detachTaskSession }, { engineSwitchedReason }, { updateSessionRecord }] = await Promise.all([
    import('./task-session-claim.js'), import('./engine-switch-marker.js'), import('../session-tracker.js')]);
  await updateSessionRecord(sid, { archived: true, archive_reason: engineSwitchedReason(resolveEngine(sw.from_engine)), supersededBy: sw.from_session_id }).catch(() => {});
  await detachTaskSession(taskId, sid, 'engine switch did not start').catch(() => {});
}

/** Ask the host for an owed stop until it confirms. After a restart the host's link sends it (session-stop.ts flush). */
async function askOwedStop(taskId: string, rec: SessionRecord, everyMs: number): Promise<void> {
  const { endReplacedSession } = await import('./replaced-session.js');
  for (;;) {
    await new Promise<void>((r) => { setTimeout(r, everyMs).unref?.(); });
    if (isServerStopping()) return;
    const ended = await endReplacedSession(rec, { taskId }).then(() => true, () => false);
    if (ended) return log.session.info('engine switch: the start that was never confirmed is stopped by its host', { taskId, sessionId: rec.claudeSessionId });
  }
}

/** The sessions of the task a start that never confirmed may have left running. One whose stop is owed to its host already is over here. */
async function unconfirmedStarts(taskId: string, sw: EngineSwitchState, holding?: string): Promise<SessionRecord[]> {
  const tracker = await import('../session-tracker.js');
  const start = sw.interrupted?.unconfirmed_start;
  const rows = await tracker.getSessionsForTask(taskId).catch(() => [] as SessionRecord[]);
  // A start the cut run already let go of (detached: its id is among the task's legacy ones) may still run too.
  if (start) {
    const { getTask } = await import('../task-manager.js');
    const legacy = (await getTask(taskId).catch(() => null))?.legacy_session_ids ?? [];
    for (const sid of legacy) {
      if (rows.some((r) => r.claudeSessionId === sid)) continue;
      const r = await tracker.getSessionByClaudeId(sid).catch(() => null);
      if (r && !r.taskId && r.legacyTaskId === taskId) rows.push(r);
    }
  }
  const ids = new Set<string>([...(start?.session_id ? [start.session_id] : []), ...(holding ? [holding] : [])]);
  for (const r of rows) {
    if (start && r.claudeSessionId !== sw.from_session_id && !r.supersededBy && (r.startedAt ?? '') >= start.since && !tookOver(r, sw)) ids.add(r.claudeSessionId);
  }
  ids.delete(sw.from_session_id);
  const out: SessionRecord[] = [];
  for (const sid of ids) {
    const rec = rows.find((r) => r.claudeSessionId === sid) ?? await tracker.getSessionByClaudeId(sid).catch(() => null);
    if (rec && !(rec.hostLost && !rec.hostLost.endedAt)) out.push(rec);
  }
  return out;
}
