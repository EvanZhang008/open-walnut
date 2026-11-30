/**
 * Startup reconcile: expire the notifications nobody can ever settle.
 *
 * Two families, one rule: a notification needs a lifecycle, and a notification
 * whose lifecycle can no longer advance must be STAMPED rather than left looking
 * live. For a permission that means "nobody can answer this" (below); for an
 * error it means "nothing can ever recover this" — its session is dead, or the
 * record predates recoveryKey entirely and no success signal can reach it.
 *
 * Original doc for the permission half:
 *
 * A permission lives in TWO places — the session record's `pendingPermission`
 * and a durable notification keyed `perm:<requestId>`. Every death path clears
 * the record's copy (the terminal-transition clear + healStalePendingPermissions
 * in session-tracker.ts), but until the expiry work landed nothing ever stamped
 * the NOTIFICATION, so an unanswered request stayed `resolved: undefined`. The
 * panel reads that as "still pending": a permanent phantom in the Needs Action
 * rail whose Approve/Deny buttons 404 against a session that died days ago.
 *
 * Both live paths now stamp as they clear, so this reconcile exists for the
 * BACKLOG — records already orphaned before that shipped (the live prod one had
 * been sitting on a dead Error session), plus anything a crash left half-done.
 * It runs once at startup, right after the record-side heal so it observes
 * healed state.
 *
 * Lives in its own module (rather than inside server.ts) so it is unit-testable
 * without booting a server. It may import session code freely — the direction
 * that must stay clean is store.ts, which imports only leaves.
 */

import {
  listNotifications, resolvePermissionNotification,
  expireErrorNotifications, expireKeylessErrorNotifications, expireQuietErrorNotifications,
  pruneResolvedErrorNotifications, writtenHere,
  type NotificationRecord,
} from './store.js';
import { getSessionByClaudeId, cannotAnswerPrompts } from '../session-tracker.js';
import { getTask } from '../task-manager.js';
import { conditionKeysOf } from './route-condition.js';
import { log } from '../../logging/index.js';

/** The request id a permission record is about; legacy rows only have dedupKey. */
function requestIdOf(record: { requestId?: string; dedupKey: string }): string | null {
  if (record.requestId) return record.requestId;
  if (record.dedupKey.startsWith('perm:')) return record.dedupKey.slice(5) || null;
  return null;
}

/**
 * Stamp `expired` on every unresolved permission notification whose request can
 * no longer be answered. Returns how many it expired.
 *
 * Expires when the session is GONE, when it is terminal (error, or a stop the rescue can no
 * longer undo: cannotAnswerPrompts), or when
 * it is alive but has moved on to a different (or no) pending request — that last
 * case is the ask being superseded, which is just as unanswerable.
 *
 * Leaves alone: a live session still holding THIS exact request (genuinely
 * pending — the whole point of the rail), and a session in the
 * `remote_unreachable` carve-out, where "error" means the tunnel dropped rather
 * than the CLI died, so the remote process may still be waiting on this very
 * question. Same carve-out both record-side clears use. A session stopped in a way the rescue may
 * still undo (cannotAnswerPrompts) keeps its card while it holds this very request.
 */
export async function expireOrphanedPermissionNotifications(): Promise<number> {
  let expired = 0;
  let checked = 0;
  try {
    const { feed } = await listNotifications();
    for (const record of feed) {
      if (record.kind !== 'permission' || record.resolved) continue;
      const requestId = requestIdOf(record);
      if (!requestId) continue;
      checked++;

      let reason: string | null = null;
      if (!record.sessionId) {
        // No deep-link target at all — nothing to answer against.
        reason = 'no_session_id';
      } else {
        const session = await getSessionByClaudeId(record.sessionId);
        if (!session) reason = 'session_missing';
        else if (session.status_reason === 'remote_unreachable') reason = null;
        else if (cannotAnswerPrompts(session)) {
          // The same rule as the record side: a stop the rescue may still undo keeps its card.
          reason = 'session_terminal';
        } else if (session.pendingPermission?.requestId !== requestId) {
          reason = 'request_superseded';
        }
      }
      if (!reason) continue;

      await resolvePermissionNotification(requestId, 'expired');
      expired++;
      log.notif.info('expired orphaned permission notification', {
        dedupKey: record.dedupKey, requestId, sessionId: record.sessionId ?? null, reason,
      });
    }
  } catch (err) {
    log.notif.warn('permission notification expiry reconcile failed', {
      error: err instanceof Error ? err.message : String(err),
    });
  }
  if (checked > 0) {
    log.notif.info('startup: reconciled unresolved permission notifications', { checked, expired });
  }
  return expired;
}

/**
 * Records older than this with NO recoveryKey are pre-lifecycle debris (W7).
 *
 * 48h, not "any age": every producer that can name a condition passes a key now,
 * so a keyless record is either legacy or a producer that genuinely has no
 * lifecycle (a true one-shot event). Both deserve to settle eventually, but a
 * keyless error that arrived minutes ago may be describing something happening
 * RIGHT NOW, and stamping it on the next boot would erase a live error the user
 * hasn't seen. Two days is long enough that "nobody acted on it and nothing can
 * ever resolve it" is the honest reading.
 */
export const KEYLESS_ERROR_DEBRIS_MS = 48 * 60 * 60 * 1000;

/**
 * A `route:` card whose last occurrence is older than this is expired.
 *
 * A route card retires when that route answers again, which needs someone to
 * call it: a 507 on the voice-transcribe route from a full disk sat for a week
 * because nobody used voice input in that week. A failure nobody has seen repeat
 * in seven days is not a live error; the next one raises a fresh card.
 */
export const QUIET_ROUTE_ERROR_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * RESOLVED error records older than this leave the feed entirely.
 *
 * A recovered/expired error is a settled receipt — worth a day or two of "that
 * outage retired itself", then sediment: the live feed had 61 settled error
 * cards out of 76 records, which is what made the All section read as "so many
 * notifications" long after everything recovered. Same 48h window as the
 * keyless sweep, measured off the latest occurrence.
 */
export const RESOLVED_ERROR_RETENTION_MS = 48 * 60 * 60 * 1000;

/** The session id an error record belongs to, from its `session:<sid>` key. */
function sessionIdOfErrorKey(record: NotificationRecord): string | null {
  if (!record.recoveryKey?.startsWith('session:')) return null;
  return record.recoveryKey.slice('session:'.length) || null;
}

/** The task id a start-failure record belongs to, from its `task:<id>` key. */
function taskIdOfErrorKey(record: NotificationRecord): string | null {
  if (!record.recoveryKey?.startsWith('task:')) return null;
  return record.recoveryKey.slice('task:'.length) || null;
}

/**
 * The recovery keys of every unresolved error card, in today's normalization,
 * for seeding the in-process recovery trackers at boot.
 *
 * Every tracker (routes, sessions and tasks, git) keeps "failing" in memory
 * only, and fires on the failing-to-healthy EDGE, so a restart emptied it and
 * every card published before the restart lost its recovery signal: the first
 * healthy response, clean turn or quiet git tick found nothing failing and
 * published nothing. The store is the durable memory of what is failing; this
 * hands it back to the trackers. Run after the expiry sweep so a card it just
 * settled is not re-armed. Only this Walnut's own cards: the trackers watch
 * this process, and a recovery it publishes never retires another instance's.
 */
/**
 * The sessions with an unresolved error card of this Walnut, by their task: the
 * server's map that retires them when their task goes on in another session or
 * completes (server.ts recoverSessionErrors) outlives a restart only through this.
 */
export async function unresolvedSessionErrorsByTask(): Promise<Array<{ taskId: string; sessionId: string }>> {
  try {
    const { feed } = await listNotifications();
    const out: Array<{ taskId: string; sessionId: string }> = [];
    for (const record of feed) {
      if (record.kind !== 'operation-error' || record.resolved || !record.taskId || !writtenHere(record)) continue;
      const sid = sessionIdOfErrorKey(record);
      if (sid) out.push({ taskId: record.taskId, sessionId: sid });
    }
    return out;
  } catch {
    return [];
  }
}

export async function unresolvedErrorRecoveryKeys(): Promise<string[]> {
  try {
    const { feed } = await listNotifications();
    const keys = new Set<string>();
    for (const record of feed) {
      if (record.kind !== 'operation-error' || record.resolved || !record.recoveryKey) continue;
      if (!writtenHere(record)) continue;
      for (const key of conditionKeysOf(record)) keys.add(key);
    }
    return [...keys];
  } catch (err) {
    log.notif.warn('reading unresolved error keys for tracker seeding failed', {
      error: err instanceof Error ? err.message : String(err),
    });
    return [];
  }
}

/**
 * Startup reconcile: settle the error notifications whose lifecycle is over.
 *
 * Two independent sweeps, deliberately in this order:
 *
 * 1. DEAD SESSIONS. A `session:<sid>` error recovers when that session's next
 *    turn completes — so when the session is gone or terminal, its recovery
 *    signal will never arrive and the card would sit red forever (the live feed's
 *    session runtime/delivery/transport cards were exactly this). 'expired', not
 *    'recovered': the session died, it wasn't fixed, and claiming otherwise would
 *    be a lie the user acts on.
 *
 *    A session that is terminal but 'remote_unreachable' is EXEMPT, matching the
 *    permission sweep above: that "error" is a dropped tunnel, not death — the
 *    remote CLI may still be running and may still produce a clean result.
 *
 * 2. KEYLESS DEBRIS (W7). Records that predate recoveryKey entirely: no key, so
 *    no success can reach them, and their conditions are no longer verifiable.
 *    One age rule, no per-producer special-casing — see KEYLESS_ERROR_DEBRIS_MS.
 *
 * Returns the counts so the caller can log one line. Never throws: a reconcile
 * failing must not take down boot.
 */
export async function expireStaleErrorNotifications(
  now = Date.now(),
): Promise<{ deadSession: number; keylessDebris: number; prunedResolved: number }> {
  let deadSession = 0;
  let keylessDebris = 0;
  let prunedResolved = 0;
  try {
    const { feed } = await listNotifications();

    // ── 1. Errors belonging to sessions that can never report again ──
    // Collect keys first, then ONE store write: a per-record write would take the
    // cross-process file lock once per card (the feed cap is 200).
    const deadKeys = new Set<string>();
    const checkedSessions = new Map<string, boolean>(); // sid → is dead
    for (const record of feed) {
      if (record.kind !== 'operation-error' || record.resolved) continue;
      const sid = sessionIdOfErrorKey(record);
      if (!sid) continue;
      let dead = checkedSessions.get(sid);
      if (dead === undefined) {
        const session = await getSessionByClaudeId(sid).catch(() => null);
        dead = !session
          || (session.status_reason !== 'remote_unreachable'
            && (session.process_status === 'stopped' || (session.process_status === 'error' && session.pid == null)));
        checkedSessions.set(sid, dead);
      }
      if (dead) deadKeys.add(record.recoveryKey!);
    }
    // A start failure is keyed by its TASK (the session it was starting never
    // existed) and recovers when that task next starts. A task that is gone or
    // complete will never start again, so its card waits for nothing.
    const checkedTasks = new Map<string, boolean>(); // task id → is gone
    for (const record of feed) {
      if (record.kind !== 'operation-error' || record.resolved) continue;
      const taskId = taskIdOfErrorKey(record);
      if (!taskId) continue;
      let gone = checkedTasks.get(taskId);
      if (gone === undefined) {
        const task = await getTask(taskId).catch(() => null);
        gone = !task || task.phase === 'COMPLETE';
        checkedTasks.set(taskId, gone);
      }
      if (gone) deadKeys.add(record.recoveryKey!);
    }
    if (deadKeys.size > 0) {
      const { expired } = await expireErrorNotifications([...deadKeys]);
      deadSession = expired.length;
      for (const rec of expired) {
        log.notif.info('expired error notification for a dead session or finished task', {
          dedupKey: rec.dedupKey, recoveryKey: rec.recoveryKey ?? null,
        });
      }
    }

    // ── 2. Pre-lifecycle debris, and route failures nobody has seen in a week ──
    const { expired: debris } = await expireKeylessErrorNotifications(KEYLESS_ERROR_DEBRIS_MS, now);
    const { expired: quietRoutes } = await expireQuietErrorNotifications('route:', QUIET_ROUTE_ERROR_MS, now);
    debris.push(...quietRoutes);
    keylessDebris = debris.length;
    if (keylessDebris > 0) {
      log.notif.info('expired pre-lifecycle error debris (keyless, unresolvable)', {
        count: keylessDebris,
        // Titles, not the whole records: enough to recognise what was swept if
        // this ever eats something it shouldn't have.
        titles: debris.slice(0, 10).map(r => r.title),
      });
    }

    // ── 3. Settled receipts past their retention ──
    // Safe to run right after the sweeps above: the prune ages off `resolvedAt`,
    // so a card they just stamped starts its retention clock now rather than
    // being erased in the same breath.
    const { pruned } = await pruneResolvedErrorNotifications(RESOLVED_ERROR_RETENTION_MS, now);
    prunedResolved = pruned.length;
    if (prunedResolved > 0) {
      log.notif.info('pruned settled error notifications past retention', {
        count: prunedResolved,
        titles: pruned.slice(0, 10).map(r => r.title),
      });
    }
  } catch (err) {
    log.notif.warn('error notification expiry reconcile failed', {
      error: err instanceof Error ? err.message : String(err),
    });
  }
  if (deadSession > 0 || keylessDebris > 0 || prunedResolved > 0) {
    log.notif.info('startup: reconciled unresolved error notifications', { deadSession, keylessDebris, prunedResolved });
  }
  return { deadSession, keylessDebris, prunedResolved };
}
