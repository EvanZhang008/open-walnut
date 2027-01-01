/**
 * The stop a completed task decided for its sessions, kept on the session record until it
 * reaches the CLI (`taskCompleteStop`), so neither a restart nor an offline host loses it.
 *
 * 2026-11-18: a session completed its own task mid-turn, so it was to stop when that turn
 * ended, a wait kept only in memory. A deploy restarted the server 20 minutes later and the
 * wait was gone; 19 s after the boot the completed-task migration marked the session stopped,
 * cleared its pid and announced it, while the stop it sent reached nothing ("owner stop: host
 * daemon not connected, nothing signalled"). The CLI kept running, and the task's workspace
 * cleanup, reading the record, removed the node_modules it was using.
 *
 * Two states:
 *  - 'turn_end': the session completed its own task mid-turn (self-complete-stop.ts). The
 *    task's other writes leave it alone, and after a restart the wait is watched again with
 *    its own deadline (resumeTaskCompleteStops).
 *  - 'undelivered': its host's daemon was not connected, or the stop failed on the way. A
 *    record not yet written stopped keeps its state and pid (it is alive as far as anyone
 *    knows), for as long as its host is away: it is never written stopped while nobody
 *    stopped it. The stop is sent when the host connects (flushTaskCompleteStops, from the
 *    daemon pool's host-connected callback), once what was done to its task while this
 *    server was away is known here (away-work.ts, which looks again and bounds the wait).
 *    A pass that did not decide the completion now (a server's start, a later write to the
 *    complete task) sends nothing itself: it leaves the stop here, to be sent the same way.
 * A task reopened meanwhile drops the marker: its session goes on.
 */
import { log } from '../../logging/index.js';
import { keepStoreWork } from '../../lib/kept-work.js';
import { awayWorkLeft, lookAgain, neverAwaySince, readAwayWork } from './away-work.js';
import type { SessionRecord } from '../types.js';
import { cliHostOf } from './session-row-owner.js';

type Marker = NonNullable<SessionRecord['taskCompleteStop']>;

async function taskStillComplete(rec: SessionRecord): Promise<boolean> {
  const { stillComplete } = await import('./self-complete-stop.js');
  return !!await stillComplete(rec.claudeSessionId);
}

/**
 * The ACP sessions among `sessionIds` whose worker this server holds live: it stops them
 * itself (stopAcpWorkers in session-tracker.ts), so their host's link does not matter.
 */
export async function liveAcpSessionIds(sessionIds: string[]): Promise<Set<string>> {
  const out = new Set<string>();
  try {
    const { sessionRunner } = await import('../../providers/claude-code-session.js');
    for (const sid of sessionIds) if (sessionRunner.findAcpSession(sid)) out.add(sid);
  } catch { /* runner unavailable: no live worker here */ }
  return out;
}

/** The slice of the session database these reads use (session-db.ts's handle). */
interface Db { prepare(sql: string): { all(...args: unknown[]): unknown[] } }

/**
 * The hosts of `sessionIds` (those that still name a process) whose daemon a stop cannot
 * reach now: owner-stop.ts's own test, the pooled connected link, never a dial. A failed
 * lookup counts as reachable: the stop is sent as before, and an answer that it reached
 * nothing is recorded (noteStopUndelivered).
 */
export async function unreachableOwnerHosts(db: Db, sessionIds: string[]): Promise<Set<string>> {
  const out = new Set<string>();
  try {
    // By primary key; a session with neither a pid nor a live status has no process to stop.
    const hosts = db.prepare(`SELECT DISTINCT COALESCE(NULLIF(host, ''), '__local__') AS h FROM sessions
      WHERE claude_session_id IN (SELECT value FROM json_each(?)) AND (pid IS NOT NULL OR process_status NOT IN ('stopped', 'error'))`)
      .all(JSON.stringify(sessionIds)) as { h: string }[];
    if (hosts.length === 0) return out;
    const { ownerConnection } = await import('./owner-stop.js');
    for (const { h } of hosts) {
      const conn = await ownerConnection(h).catch(() => null);
      if (!conn?.connected) out.add(h);
    }
  } catch {
    out.clear();
  }
  return out;
}

/**
 * After a pass left stops undelivered: a host that connected while the pass read had its
 * connect's flush look before these markers landed, so it is flushed once more.
 */
export async function recheckUndeliveredHosts(hosts: string[]): Promise<void> {
  try {
    const { ownerConnection } = await import('./owner-stop.js');
    for (const h of hosts) {
      // Nobody awaits it: the flush keeps its read of the store itself, as each stop waits on the host.
      if (!(await ownerConnection(h).catch(() => null))?.connected) continue;
      void flushTaskCompleteStops(h).catch((err: unknown) => {
        log.session.warn('task complete stop: the stops left owed could not be looked at; the next look at their host tries again', { host: h, error: err instanceof Error ? err.message : String(err) });
        lookAgain(h);
      });
    }
  } catch { /* the host's next connect flushes them */ }
}

/** Drop the marker, only if it is still the one in `state` (a newer decision wins). */
export async function clearTaskCompleteStop(sid: string, state: Marker['state']): Promise<void> {
  const { updateSessionRecordConditionally } = await import('../session-tracker.js');
  await updateSessionRecordConditionally(sid, { taskCompleteStop: undefined },
    (current) => current.taskCompleteStop?.state === state).catch(() => null);
}

/** A stop sent for a record already written stopped did not arrive: send it again, after a while or on the host's next connect. */
export async function noteStopUndelivered(sid: string, why: string): Promise<void> {
  try {
    const { updateSessionRecordConditionally } = await import('../session-tracker.js');
    const marker: Marker = { at: new Date().toISOString(), state: 'undelivered' };
    const updated = await updateSessionRecordConditionally(sid, { taskCompleteStop: marker },
      (current) => current.taskCompleteStop?.state !== 'turn_end');
    if (!updated) return;
    lookAgain(updated.host ?? '__local__');
    log.session.info('task complete stop: not delivered, sent again when its host connects', { sessionId: sid, host: updated.host ?? '__local__', why });
  } catch (err) {
    log.session.warn('task complete stop: the undelivered stop was not recorded', { sessionId: sid, error: err instanceof Error ? err.message : String(err) });
  }
}

/**
 * The turn of a session that completed its own task ended, and what was done while this server was away is
 * not known here yet (away-work.ts looks again): its stop is owed like any other until then. False: known.
 * `since`: when it completed the task.
 */
export async function oweUntilAwayWorkKnown(rec: SessionRecord, since: number): Promise<boolean> {
  const host = cliHostOf(rec);
  if (await neverAwaySince(host, since)) return false;
  const known = await readAwayWork(host);
  if (known === 'no_link' || (known === 'known' && !(rec.taskId && await awayWorkLeft(host, rec.taskId)))) return false;
  const { updateSessionRecordConditionally } = await import('../session-tracker.js');
  const owed = await updateSessionRecordConditionally(rec.claudeSessionId, (row) => ({ taskCompleteStop: { at: row.taskCompleteStop?.at ?? new Date().toISOString(), state: 'undelivered', actor: true } }),
    (row) => row.taskCompleteStop?.state !== 'undelivered');
  if (owed) log.session.info('task complete stop: what was done while this server was away is not known yet; the stop at the turn\'s end stays owed', { sessionId: rec.claudeSessionId, taskId: rec.taskId, host });
  return true;
}

/**
 * At startup (before the completed-task migration on a leader; when a host's session side starts,
 * host-boot.ts): every session this server judges that waits for its own turn's end is watched
 * again, deadline from its `at`; one whose task was reopened goes on. A copy of a row another
 * server judges (a host's, on the leader) is left to that server.
 */
export async function resumeTaskCompleteStops(): Promise<number> {
  const { listTaskCompleteStops } = await import('../session-tracker.js');
  const { stopWhenTurnEnds } = await import('./self-complete-stop.js');
  const { judgedHereRecords } = await import('./judge-of.js');
  let n = 0;
  for (const rec of judgedHereRecords(await listTaskCompleteStops({ state: 'turn_end' }))) {
    const sid = rec.claudeSessionId;
    if (!await taskStillComplete(rec)) { await clearTaskCompleteStop(sid, 'turn_end'); continue; }
    const since = Date.parse(rec.taskCompleteStop!.at);
    stopWhenTurnEnds(sid, Number.isFinite(since) ? since : Date.now());
    n++;
  }
  if (n > 0) log.session.info('task complete stop: turn-end waits resumed at startup', { count: n });
  return n;
}

/**
 * A host connected: each stop its completed tasks could not send it goes now. A session
 * still recorded alive goes through completeTaskSessions (it marks it stopped, then asks
 * the daemon); one that completed its own task waits for its turn's end first, asking the
 * daemon (the record may be older than the turn); one already recorded stopped, whose
 * stop failed on the way, is asked again directly. A person may have given a session new work
 * while this server was away, which reopens its task: that is read first (away-work.ts), and only
 * then is each task asked whether the stop is still owed. Not read: every stop stays owed, for the
 * next look at the host.
 */
export async function flushTaskCompleteStops(hostKey: string): Promise<number> {
  const { listTaskCompleteStops, completeTaskSessions } = await import('../session-tracker.js');
  const { judgedHereRecords } = await import('./judge-of.js');
  // Kept (src/lib/kept-work.ts): no caller awaits a flush. Only the read: each stop waits on the host.
  const owed = async (): Promise<SessionRecord[]> => judgedHereRecords(await keepStoreWork(listTaskCompleteStops({ state: 'undelivered', host: hostKey })));
  const before = await owed();
  if (before.length === 0) return 0;
  if (await readAwayWork(hostKey) !== 'known') {
    log.session.warn('task complete stop: what was done while this server was away could not be read; the stops stay owed', { host: hostKey, count: before.length });
    return 0;
  }
  let sent = 0;
  for (const rec of await owed()) {
    const sid = rec.claudeSessionId;
    try {
      if (rec.taskId && await awayWorkLeft(hostKey, rec.taskId)) {
        log.session.info('task complete stop: a record of the time away that may be of its task still waits; the stop stays owed', { sessionId: sid, taskId: rec.taskId, host: hostKey });
        continue;
      }
      if (!await taskStillComplete(rec)) { await clearTaskCompleteStop(sid, 'undelivered'); continue; }
      sent++;
      if (rec.taskCompleteStop?.actor) {
        const { updateSessionRecordConditionally } = await import('../session-tracker.js');
        const { stopWhenTurnEnds } = await import('./self-complete-stop.js');
        const marker: Marker = { at: rec.taskCompleteStop.at, state: 'turn_end' };
        await updateSessionRecordConditionally(sid, { taskCompleteStop: marker }, (c) => c.taskCompleteStop?.state === 'undelivered');
        const since = Date.parse(marker.at);
        stopWhenTurnEnds(sid, Number.isFinite(since) ? since : Date.now());
        continue;
      }
      const recordedEnded = (rec.process_status === 'stopped' || rec.process_status === 'error') && rec.pid == null;
      if (!recordedEnded) { await completeTaskSessions([sid]); continue; }
      const outcome = await resend(rec);
      if (outcome === 'stopped' || outcome === 'refused') await clearTaskCompleteStop(sid, 'undelivered');
      else lookAgain(hostKey);
    } catch (err) {
      log.session.warn('task complete stop: the stop was not sent when its host came back; the next look at it tries again', { sessionId: sid, host: hostKey, error: err instanceof Error ? err.message : String(err) });
      lookAgain(hostKey);
    }
  }
  if (sent > 0) log.session.info('task complete stop: undelivered stops sent on connect', { host: hostKey, count: sent });
  return sent;
}

async function resend(rec: SessionRecord): Promise<string> {
  const { stopThroughOwner, stopAcpThroughOwner } = await import('./owner-stop.js');
  const { isAcpEngine } = await import('../agents/engine-registry.js');
  if (isAcpEngine(rec.engine) && rec.acpRuntimeId) return stopAcpThroughOwner(rec, 'task_completed');
  return stopThroughOwner(rec, 'maintenance', 'task_completed');
}
