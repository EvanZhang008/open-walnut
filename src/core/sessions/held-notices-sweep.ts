/**
 * The held notices' upkeep (held-notices.ts), on the server that opened their file:
 *  - boot: the file is read (held-notices-store.ts openStore), so what waited before the restart
 *    still waits, by its own clock;
 *  - every SWEEP_MS (the first lap FIRST_LAP_MS after boot, once the session store has settled):
 *      a notice past its age limit (HOLD_MAX_MS) is dropped, never one that holds a task's own
 *      note (held-notices-store.ts keptWhole): that waits until it is delivered;
 *      a session that is gone hands what waits for it to the session that took over (an engine
 *      switch's, an ACP id's replacement, the task's current session); with none, two laps in a
 *      row, it is dropped (an id that changes moves its notices at once: migrateSessionQueue);
 *      notices a message took and never said whether it carried them wait again.
 * A dropped NOTE (task_send wake=false: it has a message id) is recorded so (op_result reads it)
 * and its sending session is told, one notice per sender (flushDropTells): at the session its
 * task goes on with when that one is gone, kept on disk until it is told and tried again every lap
 * while telling fails (TELL_KEEP_MS at most); with no live session to take it, the note's fate says
 * so. That notice asks nothing either (outcome note-dropped): nobody waited on the note, so it
 * rides the sender's next message (DROP_TELL_KEY, never aged or capped out) and never starts a turn.
 * What a gone session drops leaves a record its sender can read, but for Walnut's own status notices:
 * a note its fate; a tell (its sender's session gone too) the fates of the notes it told of; a
 * topic's fold its posts, back to the topic as unread (topic-delivery.ts returnFoldsUnread, done
 * before the drop and tried again next lap while it fails).
 *
 * A quiet note (quiet-notes.ts: a session's wake=false note, a script's no-reply note) rides its
 * target's next message, and goes on its own once the oldest held for that target waited 15 minutes
 * or 10 wait, whichever comes first (hold-limits.ts QUIET_NOTE_BATCH, every sender together; without
 * this limit, notes to an idle task could wait for its next message indefinitely): all of
 * them and everything else held for it in ONE message, to an idle target or a stopped one (that
 * message starts it). A task that waits on the user or is snoozed takes them only in a quiet turn (it
 * moves no phase, marks nothing unread, pushes nothing), its stopped session resumed by the quiet row
 * itself; one no quiet turn can reach waits for its next message. A session whose task is gone is
 * never started for them. What a wait sets off (a sender's tell, a drop for a completed
 * task) keeps its 60-minute base (hold-limits.ts TELL_AFTER_BASE_MS, RIDER_DROP_AFTER_MS).
 * Notes go together because each one sent alone would cost its target a full turn just to
 * acknowledge it. A batched notice (org/direction-notice.ts)
 * goes alone by its own rule, and Walnut's own wake=false notes by the quiet notes'; a
 * sender's tell and Walnut's riding status notices never do: they ride.
 * The cold hold's lap (deliverDueQuietNotes, cold-hold.ts) looks at what waits: its task complete,
 * it is recorded not delivered and its senders told; what cannot go when due (a turn it cannot join, a switch,
 * a snooze) tells a note's sender once that it is not delivered yet, and why (QUIET_WAITS;
 * no message may ever be lost, and its sender must always be told: on 2026-11-24 two notes had
 * waited 6 h and 16 h for stopped sessions, their senders never told). It stays held all the same, and the lap logs
 * a warning with its age at each LONG_WAIT_LOG_HOURS (2026-12-01: 667 minutes, no log line).
 */
import { watchLoop, type WatchLoop } from '../watch-guard/loops.js';
import { log } from '../../logging/index.js';
import {
  DROP_TELL_KEY, TELL_KEEP_MS, batchDue, batchFellDueAt, closeStore, expiredByAge, held, keptWhole, metaOf, oldestQuietAt, oldestWatchedAt, openStore, persist, pruneFates, quietDueAt,
  quietWatched, setQuietWaitWhy, settleTells, storeLoading, storeOpened, taken, waitingNote, type BatchDueWhy, type BatchPick, type DropTell, type Held, type TellKind,
} from './held-notices-store.js';
import {
  DROP_WHY, TELL_OUTCOME, dropParts, holdFoldedNotice, moveHeldNotices, nextStillWaitingTellAt, pendingHeldNotices, putBack, renderTell, takeDropTells,
  tellStillWaiting, tellUndeliverable,
} from './held-notices.js';
import { randomUUID } from 'node:crypto';
import { isAcpEngine } from '../agents/engine-registry.js';
import { dropWant, startToolRunning, stopToolRunning, wantTool } from './tool-running.js';
import { COLD_HOLD_MAX_MS, HOLD_EARLY_MS, HOLD_LAP_MS, RIDER_DROP_AFTER_MS, TELL_AFTER_BASE_MS } from './hold-limits.js';
import type { SessionRecord } from '../types.js';
import { personStopNow } from './person-stop.js';

const SWEEP_MS = 10 * 60_000;
/**
 * The first lap, this long after boot (the session store has settled by then): production restarts
 * about every 8 to 13 minutes on a busy day, and a first lap one SWEEP_MS after boot never ran
 * (2026-11-25: a notice for a completed task stayed held across four restarts in 30 minutes).
 */
export const FIRST_LAP_MS = 60_000;
/** A message that took notices and said nothing for this long did not carry them. */
const TAKEN_STALE_MS = 10 * 60_000;

let timer: ReturnType<typeof setInterval> | null = null;
let beat: WatchLoop | null = null;
let firstLap: ReturnType<typeof setTimeout> | null = null;

/** Server boot (the leader): read the file, then sweep every SWEEP_MS. Idempotent. */
export async function startHeldNotices(): Promise<void> {
  await openStore();
  startToolRunning((sid) => { void joinRunningTurn(sid); });
  // Quiet notes a restart kept: the cold hold's lap looks at them by their own clock (deliverDueQuietNotes).
  if ([...held.keys()].some((sid) => oldestWatchedAt(sid) !== null)) {
    void import('./cold-hold.js').then((m) => m.noteQuietHold()).catch(() => {});
  }
  if (timer) return;
  beat = watchLoop('held-notices', SWEEP_MS);
  timer = setInterval(() => beat?.tick(() => sweepHeldNotices()), SWEEP_MS);
  timer.unref?.();
  firstLap = setTimeout(() => { firstLap = null; void sweepHeldNotices(); }, FIRST_LAP_MS);
  firstLap.unref?.();
}

/** Server stop: no more sweeps; resolves once what waits is on disk. */
export async function stopHeldNotices(): Promise<void> {
  if (timer) clearInterval(timer);
  timer = null;
  beat?.stop();
  if (firstLap) clearTimeout(firstLap);
  firstLap = null;
  stopToolRunning();
  await closeStore();
}

/** The task each held part names (a quiet note names its target's), for a session whose record is gone. */
function tasksOf(sid: string): string[] {
  const out = new Set<string>();
  for (const v of held.get(sid)?.values() ?? []) for (const p of v.parts ?? []) { const t = metaOf(p).task; if (t) out.add(t); }
  return [...out];
}

/**
 * Where a session's held notices go now: `stay` (it is there, a switch of its task runs, or nothing
 * is known), `gone`, or the id of the session that goes on for it: the one an engine switch or an ACP
 * id's replacement names, else its task's current session.
 */
async function whereNow(sid: string): Promise<'stay' | 'gone' | { to: string }> {
  try {
    const { getSessionByClaudeId, getAcpIdentityReplacementTarget } = await import('../session-tracker.js');
    const rec = await getSessionByClaudeId(sid);
    if (rec && !rec.archived) return 'stay';
    const sw = await import('./engine-switch.js');
    // A switch or a move of its task runs: what waits goes with it when it is done.
    if (sw.switchingFrom(sid) || sw.movingFrom({ sessionId: sid }) || (rec?.taskId && sw.isSwitching(rec.taskId))) return 'stay';
    const named = rec ? rec.supersededBy ?? getAcpIdentityReplacementTarget(rec) ?? undefined : undefined;
    const { getTask } = await import('../task-manager.js');
    const tasks = rec?.taskId ? [rec.taskId] : tasksOf(sid);
    const current = await Promise.all(tasks.map(async (id) => (await getTask(id).catch(() => null))?.session_id ?? undefined));
    for (const next of [named, ...current]) {
      if (!next || next === sid) continue;
      const to = await getSessionByClaudeId(next);
      if (to && !to.archived) return { to: next };
    }
    return 'gone';
  } catch (err) {
    log.session.warn('held notices: could not read where a session stands; they stay', { sessionId: sid, error: err instanceof Error ? err.message : String(err) });
    return 'stay';
  }
}

/**
 * Sessions a lap found gone, and when: only a second lap that finds one still gone drops what waits
 * for it, so a switch or a retry caught between archiving the old session and naming the new one
 * (SWEEP_MS apart at least) is never taken for gone.
 */
const goneSince = new Map<string, number>();

/** One lap. Returns how many notices were dropped and how many moved to a session that goes on. */
export async function sweepHeldNotices(now = Date.now()): Promise<{ dropped: number; moved: number }> {
  let dropped = 0;
  let moved = 0;
  let changed = false;
  for (const [token, t] of [...taken]) {
    if (now - t.at <= TAKEN_STALE_MS) continue;
    putBack(token);
    changed = true;
  }
  for (const sid of goneSince.keys()) if (!held.has(sid)) goneSince.delete(sid);
  for (const sid of [...held.keys()]) {
    const slot = held.get(sid);
    if (!slot) continue;
    for (const [key, v] of [...slot]) {
      if (!expiredByAge(v, now)) continue;
      slot.delete(key);
      dropParts(sid, v.parts ?? [], DROP_WHY.age, now);
      dropped++;
      changed = true;
    }
    if (!slot.size) { held.delete(sid); continue; }
    const where = await whereNow(sid);
    if (where === 'stay') {
      goneSince.delete(sid);
      const n = await dropRidersOfComplete(sid, now);
      if (n > 0) { dropped += n; changed = true; }
      continue;
    }
    if (where !== 'gone') {
      goneSince.delete(sid);
      moved += await moveHeldNotices(sid, where.to);
      continue;
    }
    // Gone on the first look: the next lap decides.
    if (!goneSince.has(sid)) { goneSince.set(sid, now); continue; }
    // Read again after the awaits: a send may have taken them meanwhile.
    const still = held.get(sid);
    if (!still?.size) { goneSince.delete(sid); continue; }
    // A topic's folded posts go back to the topic as unread before they go. A topic that could not
    // be written keeps its folds for the next lap; everything else goes now. What changed during
    // the return (a fold held meanwhile) waits for the next lap whole.
    const { tried, failed } = await topicFoldsReturned(sid, still);
    if (held.get(sid) !== still || topicFolds(still).some((p) => !tried.has(p))) continue;
    const keep = (v: Held) => (v.parts ?? []).some((p) => failed.has(metaOf(p).topic ?? ''));
    const go = [...still].filter(([, v]) => !keep(v));
    const kept = still.size - go.length;
    if (!kept) { goneSince.delete(sid); held.delete(sid); } else for (const [key] of go) still.delete(key);
    if (!go.length) continue;
    changed = true;
    for (const [, v] of go) dropParts(sid, v.parts ?? [], DROP_WHY.gone, now);
    dropped += go.length;
    log.session.info('held notices dropped: their session is gone', { sessionId: sid, keys: go.map(([key]) => key), keptForRetry: kept });
  }
  if (pruneFates(now)) changed = true;
  if (changed) await persist();
  // Anything still waiting past the stuck limit rings the delivery.stuck alarm (delivery-stuck.ts),
  // counted before the tells and parks so a failure there never leaves the alarm an old reading.
  await import('./delivery-stuck.js').then((m) => m.reportStuckMessages(now)).catch(() => {});
  await flushDropTells();
  await wakeParked(now);
  return { dropped, moved };
}

/**
 * Walnut's own notices (those the quiet lap does not watch: a status notice, a subtask's
 * completion its reply told, a request's reminder; quietWatched is false) held for a session whose task is
 * complete, once they waited RIDER_DROP_AFTER_MS (60 minutes): dropped, recorded so (DROP_WHY.complete), as the
 * quiet notes of such a target are (lookAtQuiet). Before, they waited out the 3-day age limit
 * (2026-11-25 audit: a title-topic notice held 13.6 hours for a completed task, neither carried nor
 * dropped). A task reopened before then gets them on its next message. Returns how many went.
 */
async function dropRidersOfComplete(sid: string, now: number): Promise<number> {
  const due = (slot: Map<string, Held> | undefined) => [...(slot ?? [])]
    // A topic's folded posts are left to the gone-session path, which returns them to the topic unread.
    // A task's own words (keptWhole) wait for their target's next message, as the age limit leaves them.
    .filter(([key, v]) => now - v.at >= RIDER_DROP_AFTER_MS && !(v.parts ?? []).some((p) => quietWatched(key, p) || !!metaOf(p).topic || keptWhole(p)));
  if (due(held.get(sid)).length === 0) return 0;
  try {
    const { getSessionByClaudeId } = await import('../session-tracker.js');
    const rec = await getSessionByClaudeId(sid);
    if (!rec?.taskId) return 0;
    const { getTask } = await import('../task-manager.js');
    if ((await getTask(rec.taskId).catch(() => null))?.phase !== 'COMPLETE') return 0;
  } catch {
    return 0;
  }
  // Read again after the awaits: a message may have carried them meanwhile.
  const slot = held.get(sid);
  const go = due(slot);
  for (const [key, v] of go) {
    slot!.delete(key);
    dropParts(sid, v.parts ?? [], DROP_WHY.complete, now);
  }
  if (slot && !slot.size) held.delete(sid);
  if (go.length > 0) log.session.info('held notices dropped: their target\'s task is complete', { sessionId: sid, keys: go.map(([key]) => key) });
  return go.length;
}

/** The parts of `slot`'s notices that are a topic's fold (topics/topic-text.ts FoldPart). */
function topicFolds(slot: Map<string, Held>): unknown[] {
  return [...slot.values()].flatMap((v) => (v.parts ?? []).filter((p) => !!metaOf(p).topic));
}

/**
 * Give the topic folds among `slot`'s notices back to their topics as unread: `tried` are the parts
 * it handled, `failed` the topics that could not be written (their folds stay for the next lap).
 */
async function topicFoldsReturned(sid: string, slot: Map<string, Held>): Promise<{ tried: Set<unknown>; failed: Set<string> }> {
  const folds = topicFolds(slot);
  const tried = new Set(folds);
  if (!folds.length) return { tried, failed: new Set() };
  try {
    const { returnFoldsUnread } = await import('../topics/topic-delivery.js');
    return { tried, failed: await returnFoldsUnread(folds) };
  } catch (err) {
    log.session.warn('held notices: a gone session\'s topic posts could not go back unread; kept, tried again next lap', {
      sessionId: sid, error: err instanceof Error ? err.message : String(err),
    });
    return { tried, failed: new Set(folds.map((p) => metaOf(p).topic ?? '')) };
  }
}

export { DROP_TELL_KEY };

/**
 * Where a sender is told now: its own session while that is there, else the session its task goes
 * on with (the sender's record names the task, or the note did); else why not (`final`: its task is
 * complete, so it is never tried again). Throws when the stores cannot be read (tried again).
 */
async function tellWhere(t: DropTell): Promise<string | { why: string; final: boolean }> {
  const { getSessionByClaudeId } = await import('../session-tracker.js');
  const rec = await getSessionByClaudeId(t.callerSid);
  const { getTask } = await import('../task-manager.js');
  const own = rec?.taskId ?? t.fromTask;
  // A sender whose task is complete reads nothing more: recorded once, never looped on.
  if (own && (await getTask(own).catch(() => null))?.phase === 'COMPLETE') return { why: 'its task is complete', final: true };
  if (rec && !rec.archived) return t.callerSid;
  for (const taskId of new Set([rec?.taskId, t.fromTask])) {
    if (!taskId) continue;
    const next = (await getTask(taskId).catch(() => null))?.session_id;
    const to = next && next !== t.callerSid ? await getSessionByClaudeId(next) : null;
    if (next && to && !to.archived) return next;
  }
  return { why: 'no live session of it or of its task can take the notice', final: false };
}

export { TELL_OUTCOME };

/**
 * Tell each sender, in one notice, the notes of its that were dropped unread. The notice is held for
 * the sender's next message (it asks nothing) as a `whole` part under DROP_TELL_KEY, in the same file
 * and the same write that takes the tell off the queue, so no age limit or cap drops it. A tell no
 * live session can take is written on its note's fate (tellUndeliverable); one that failed for an
 * error waits for the next try (the next drop, or the next lap), until TELL_KEEP_MS. Never throws.
 */
export async function flushDropTells(now = Date.now()): Promise<number> {
  const batch = takeDropTells();
  if (!batch.length) return 0;
  const untold: DropTell[] = [];
  let told = 0;
  const bySession = new Map<string, DropTell[]>();
  // Tells that a note still waits, taken back here as it went meanwhile: the ledger says so (untold).
  const back: string[] = [];
  const stale = (t: DropTell) => t.kind === 'waiting' && t.subject !== 'message' && (!t.mid || !waitingNote(t.mid));
  for (const t of batch) {
    // Delivered or dropped since it was queued: "not delivered yet" is no longer so (a drop has its own tell).
    // A message's tell (undelivered-tell.ts) is no held note: it forgets its own (forgetWaitingTells).
    if (stale(t)) { if (t.mid) back.push(t.mid); continue; }
    try {
      const where = await tellWhere(t);
      if (typeof where !== 'string') { tellUndeliverable(t, where.why, now, where.final); continue; }
      bySession.set(where, [...(bySession.get(where) ?? []), t]);
    } catch (err) {
      log.session.warn('held notices: where to tell a dropped note\'s sender could not be read; tried again later', { messageId: t.mid, error: err instanceof Error ? err.message : String(err) });
      untold.push(t);
    }
  }
  const minutes = Math.round(TELL_AFTER_BASE_MS / 60_000);
  for (const [sid, all] of bySession) {
    // Read again after the awaits: a note delivered or dropped meanwhile is not told "not delivered yet".
    const list = all.filter((t) => !stale(t));
    for (const t of all) if (stale(t) && t.mid) back.push(t.mid);
    if (!list.length) continue;
    try {
      // It names the notes it tells of: dropped in turn (this session gone too), their fates say so.
      const notes = list.map((t) => ({
        callerSid: t.callerSid, op: t.op, reason: t.reason, taskId: t.taskId, kind: t.kind ?? 'dropped' as TellKind,
        ...(t.mid ? { mid: t.mid } : {}), ...(t.fromTask ? { fromTask: t.fromTask } : {}), ...(t.subject ? { subject: t.subject } : {}), ...(t.original ? { original: t.original } : {}), ...(t.stays ? { stays: t.stays } : {}),
      }));
      const text = renderTell(notes, minutes);
      const task = list.find((t) => t.fromTask)?.fromTask;
      // `minutes`: kept to render it again when one of its notes leaves it (held-notices.ts forgetWaitingTells).
      void holdFoldedNotice<{ at: number; text: string; whole: true; told: typeof notes; minutes: number; task?: string }>(sid, DROP_TELL_KEY,
        { at: now, text, whole: true, told: notes, minutes, ...(task ? { task } : {}) },
        (parts) => parts.map((p) => p.text).join('\n\n'), { now });
      told++;
      // It rides the sender's next message; the cold hold's lap drops it, told, if the sender's task completes.
      if (storeOpened()) void import('./cold-hold.js').then((m) => m.noteQuietHold()).catch(() => {});
    } catch (err) {
      log.session.warn('held notices: a dropped note\'s sender could not be told; tried again later', { callerSid: sid, error: err instanceof Error ? err.message : String(err) });
      untold.push(...list);
    }
  }
  const again: DropTell[] = [];
  for (const t of untold) {
    const next = { ...t, tries: t.tries + 1 };
    if (now - t.at > TELL_KEEP_MS) tellUndeliverable(next, `telling it failed for ${TELL_KEEP_MS / 86_400_000} days`, now);
    else again.push(next);
  }
  settleTells(batch, again);
  if (back.length) (await import('./delivery-ledger.js')).recordSenderUntold(back);
  await persist();
  return told;
}

// ── quiet notes past the max hold ──

/** The source a batch's own delivery goes under: Walnut's, never a person's input. */
export const HELD_NOTES_SOURCE = 'held-notes';

/** One reason the quiet lap leaves what it watches waiting past the max hold. */
interface QuietWait {
  /** What holds them (the sender's tell says it). */
  cause: string;
  /** What becomes of them meanwhile (op_result's held_note says `cause: then`). */
  then: string;
  /**
   * After how many TELL_AFTER_BASE_MS (60 minutes, hold-limits.ts) of a note's wait its sender is told it is not
   * delivered yet (tellStillWaiting), or null: the wait clears by itself soon.
   */
  tellAfter: number | null;
  /** Looked at again the next lap, not QUIET_RETRY_MS later (a turn that runs ends soon). */
  soon?: true;
}

/**
 * Every reason the quiet lap leaves a held note waiting (QuietVerdict 'wait', an idle target, a
 * batch's delivery a task that holds it for the user refuses, a look that fails). A new reason names
 * whether its note's sender is told after the max hold or why it clears by itself
 * (tests/core/sessions/quiet-wait-reasons.test.ts).
 */
export const QUIET_WAITS = {
  /**
   * Due while its target runs a turn, a note goes into that turn while a tool runs (cold-hold.ts joinsTurn:
   * the CLI reads it at the tool's end, no turn of its own starts), or at the turn's next tool; until 2026-12-23 it waited for the turn's
   * end, 17 to 33 minutes in that day's audit. This wait is a turn between tools, which ends a lap before
   * the limit (quietVerdict), or one it cannot join (its task waits on the user or is snoozed, a prompt
   * is open, a quiet turn, an engine that takes no line mid-turn): it goes the first lap after that
   * turn; one that does not end for hours tells.
   */
  running: {
    cause: 'its target is running a turn that cannot take it now', then: 'it goes into that turn when it can, or once it ends, with that session\'s next message or on its own when due',
    // A turn ends by itself; one of hours (or a status left reading running) is told after three max holds.
    tellAfter: 3, soon: true,
  },
  /** A switch or a move ends in minutes; one that lasts another max hold is told like a stopped session. */
  switching: {
    cause: 'its target\'s task is switching engine or moving', then: 'it goes with the session that carries on', tellAfter: 2,
  },
  /**
   * Idle and alive, it could take a message, but notes that asked for no reply wait to go together
   * (each sent alone would cost a turn just to acknowledge it), at most 15 minutes or until 10
   * wait, unless its next message carries them first.
   */
  idle: {
    cause: 'its target is idle, and notes that asked for no reply wait up to 15 minutes, or until 10 wait, to go together',
    then: 'it goes then, with every note held for that session, unless its next message carries it first', tellAfter: 1,
  },
  /**
   * Stopped, the same: a start costs a full run (its whole context read again), so the
   * notes wait up to 15 minutes or until 10 wait, then one normal message starts the session with all
   * of them. Held, they are never lost (on disk, a task's note never ages out).
   * Its task completing drops them with their senders told. A batched notice alone starts nothing.
   */
  stopped: {
    cause: 'its target\'s session is stopped, and notes that asked for no reply wait up to 15 minutes, or until 10 wait, before they start it',
    then: 'it goes then, in one message that starts the session with every note held for it, unless the task\'s next run carries it first',
    tellAfter: 1,
  },
  /**
   * Stopped, holding only a batched notice (a direction): a batch alone
   * starts no session, so it rides the session's next message (2026-12-12: Main's stopped session
   * held 20 of his words copied from threads below for ten hours, read as going within 15 minutes).
   */
  stoppedBatch: {
    cause: 'its target\'s session is stopped, and a batched notice alone never starts it',
    then: 'it rides that session\'s next message', tellAfter: 1,
  },
  /** With the org off, CEO and the VPs take no background message (org/org-enabled.ts). */
  orgOff: {
    cause: 'the org is off, and its target (CEO or a VP) takes no background message', then: 'it rides its next message', tellAfter: 1,
  },
  /** A router's session takes only a person's words (router/delivery-scope.ts). */
  router: { cause: 'its target takes only a person\'s words', then: 'it rides the next one', tellAfter: 1 },
  /**
   * Due notes or a batch, the task waits on the user: they go only in a quiet turn (it moves no
   * phase, marks nothing unread, pushes nothing; a stopped session is resumed by the quiet
   * row), as a normal turn would move the task on the user's board (phase.ts
   * sessionTurnStartPhase: NEED_ACTION to IN_PROGRESS and back, with an unread mark and a push).
   * This wait is a session no quiet turn can reach now (quietCarries: a prompt open, other messages
   * in its queue, another quiet turn running) or ever (an ACP or embedded engine, a chat lane, a
   * session another server judges): tried again every lap, its next message carries them; a
   * note's sender is told once.
   */
  needAction: {
    cause: 'its task waits on the user and its session cannot take a quiet turn now (a prompt or other messages open, or an engine, lane or host that takes none), and a normal turn would move the task on the user\'s board',
    then: 'it goes in a quiet turn once one can carry it, or rides that session\'s next message', tellAfter: 1,
  },
  /**
   * Due notes for a task held for the user whose session ended in an error (process_status 'error'):
   * resumed quietly, its error would be cleared before he saw it and a new failure would show no card
   * (a quiet turn marks nothing). Walnut resumes no such session for notes: they ride its next message
   * (his Retry or answer), and a note's sender is told once.
   */
  sessionError: {
    cause: 'its task waits on the user or is snoozed and its session ended in an error, and Walnut resumes no failed session for notes',
    then: 'it rides that session\'s next message', tellAfter: 1,
  },
  /** The session's task is gone from the task store: Walnut starts or wakes nothing for it; the notes ride its next message. */
  taskGone: {
    cause: 'its target\'s task is not in the task list, and Walnut starts no session for a task that is not there',
    then: 'it rides that session\'s next message', tellAfter: 1,
  },
  /** Reading its stores or storing a batch's message failed: tried again every lap, its senders told once a max hold of failures went by. */
  failing: {
    cause: 'Walnut keeps failing to read or reach its target', then: 'Walnut tries it again every few minutes', tellAfter: 1,
  },
  /**
   * Notes or a batch are due and the task is snoozed (src/core/snooze.ts): as needAction, only a
   * quiet turn carries them (a stopped session resumed by it); this wait is a session no quiet turn
   * can reach. A note's sender is told once.
   */
  snoozed: {
    cause: 'its task is snoozed and its session cannot take a quiet turn now (a prompt or other messages open, or an engine, lane or host that takes none), and a normal turn would put it back on the user\'s board before the snooze ends',
    then: 'it goes in a quiet turn once one can carry it, or rides that session\'s next message, or goes once the snooze ends', tellAfter: 1,
  },
} as const satisfies Record<string, QuietWait>;
export type QuietWaitKind = keyof typeof QUIET_WAITS;

/** What op_result's held_note says of a note that waits for this reason. */
export function waitWhy(kind: QuietWaitKind): string {
  return `${QUIET_WAITS[kind].cause}: ${QUIET_WAITS[kind].then}`;
}
export const STOPPED_WAIT_WHY = waitWhy('stopped');
export const IDLE_WAIT_WHY = waitWhy('idle');
export const NEED_ACTION_WAIT_WHY = waitWhy('needAction');
export const SNOOZED_WAIT_WHY = waitWhy('snoozed');

/**
 * At most this many stopped sessions are started in one lap: after a restart, many starts spread out
 * (the next lap comes HOLD_CAPPED_LAP_MS later). A target with a live process costs no start and never
 * counts (2026-12-23: a note to nine running teams went out over three laps).
 */
export const QUIET_DELIVERIES_PER_LAP = 3;
/** A target found unable to take a batch, or with nothing due to go (or whose look failed), is looked at again after this. */
const QUIET_RETRY_MS = SWEEP_MS;
/** Until this long after its notes fell due, a target that could not take them is looked at every lap: most such waits end within minutes. */
const QUIET_RETRY_SOON_MS = 15 * 60_000;
const quietRetryAt = new Map<string, number>();
/**
 * A quiet note that waits on (a stopped session, an idle one that gets no message) is never lost,
 * and its sender is told once; but nobody read the age of what waited (2026-12-01: a reflection
 * memo for a stopped VP waited 667 minutes with nothing in the log). The lap logs one warning when
 * the oldest note held for a target passes each of these hours, then every LONG_WAIT_REPEAT_MS:
 * `/api/delivery` shows the same age as `waitingMin`.
 */
export const LONG_WAIT_LOG_HOURS = [4, 12, 24] as const;
const LONG_WAIT_REPEAT_MS = 24 * 3_600_000;
const longWaitMark = new Map<string, number>();

/** How many of the thresholds a wait of `ageMs` has passed (past the last: one more per day). */
export function longWaitStep(ageMs: number): number {
  const passed = LONG_WAIT_LOG_HOURS.filter((h) => ageMs >= h * 3_600_000).length;
  const last = LONG_WAIT_LOG_HOURS[LONG_WAIT_LOG_HOURS.length - 1]! * 3_600_000;
  return ageMs >= last + LONG_WAIT_REPEAT_MS ? passed + Math.floor((ageMs - last) / LONG_WAIT_REPEAT_MS) : passed;
}

/**
 * A batch held past its own time (its target stopped: a batch alone never starts it; or a task held
 * for the user that no quiet turn can carry): said once it first waits past that time, then at the
 * long-wait steps after it, with the reason and the time it fell due. Until then it waits by its own
 * rule (org/direction-notice.ts DIRECTION_BATCH). 2026-12-14, the VP:
 * an audit read 119 thread copies up to 17.8 hours late and could not tell one waiting for its
 * stopped leader from one waiting for its 4 hours or 20 messages: such a wait left no line at all.
 */
const longBatchWaitMark = new Map<string, { since: number; level: number; nextLookAt: number }>();
/** How often a batch past its time is read again for its line: reading it reads every part (laps come every minute, and with each hold). */
const BATCH_WAIT_LOOK_MS = 10 * 60_000;
function warnBatchWait(sid: string, kind: QuietWaitKind, target: string, now: number): void {
  const due = batchDue(sid, 'batch');
  if (!due || due.at > now) { longBatchWaitMark.delete(sid); return; }
  if ((longBatchWaitMark.get(sid)?.nextLookAt ?? 0) > now) return;
  const since = batchFellDueAt(sid) ?? now;
  const level = 1 + longWaitStep(now - since);
  // A mark of an earlier batch (it went with a message since) does not hold this one back.
  const mark = longBatchWaitMark.get(sid);
  if (mark && mark.since === since && level <= mark.level) { mark.nextLookAt = now + BATCH_WAIT_LOOK_MS; return; }
  longBatchWaitMark.set(sid, { since, level, nextLookAt: now + BATCH_WAIT_LOOK_MS });
  const oldest = oldestWatchedAt(sid);
  log.session.warn('held batch past its time, not delivered: it waits on', {
    sessionId: sid, target, dueAt: new Date(since).toISOString(), dueBy: due.why, parts: due.parts,
    pastDueMin: Math.round((now - since) / 60_000), ...(oldest !== null ? { waitingMin: Math.round((now - oldest) / 60_000) } : {}),
    reason: kind, why: waitWhy(kind),
  });
}

function warnLongWait(sid: string, kind: QuietWaitKind, target: string, now: number): void {
  const oldest = oldestQuietAt(sid);
  if (oldest === null) { longWaitMark.delete(sid); return; }
  const level = longWaitStep(now - oldest);
  if (level <= (longWaitMark.get(sid) ?? 0)) return;
  longWaitMark.set(sid, level);
  log.session.warn('held quiet notes still not delivered: they wait on', {
    sessionId: sid, target, waitingMin: Math.round((now - oldest) / 60_000), reason: kind, why: waitWhy(kind),
  });
}

/**
 * Look at `sid` again QUIET_RETRY_MS from now, or when its quiet notes or a batch held for it fall due,
 * if that is sooner (each by its own rule: a batch due already never hides the notes' time); the next
 * lap while its notes fell due less than QUIET_RETRY_SOON_MS ago.
 */
function retryLater(sid: string, now: number): void {
  const oldest = oldestQuietAt(sid);
  if (oldest !== null && now < oldest + COLD_HOLD_MAX_MS + QUIET_RETRY_SOON_MS) { quietRetryAt.delete(sid); return; }
  const next = [batchDue(sid, 'notes')?.at, batchDue(sid, 'batch')?.at].filter((at): at is number => at !== undefined && at > now)
    .map((at) => at - HOLD_EARLY_MS);
  quietRetryAt.set(sid, Math.min(now + QUIET_RETRY_MS, ...next));
}

/**
 * An idle target holding no batch, its notes' senders told (or not due a tell yet): nothing the lap
 * could do for it changes by itself, so it is looked at again only when what is held for it changes
 * (a new note: its signature here), a sender is due a tell, its task completes (wakeParked, on the
 * held-notices lap) or IDLE_RECHECK_MS went by. The cold hold's lap need not run for it.
 */
const IDLE_RECHECK_MS = 3 * 3_600_000;
const parked = new Map<string, string>();

/** What is held for `sid`, as far as a park cares: a new note or part changes it. */
function heldSig(sid: string): string {
  return JSON.stringify([...(held.get(sid) ?? [])].map(([key, v]) => [key, v.at, v.parts?.length ?? 0]));
}

function park(sid: string, now: number, tellBaseMs: number): void {
  const tell = nextStillWaitingTellAt(sid, (QUIET_WAITS.idle as QuietWait).tellAfter! * tellBaseMs, tellBaseMs);
  quietRetryAt.set(sid, Math.max(now + 1, Math.min(tell ?? Infinity, now + IDLE_RECHECK_MS)));
  parked.set(sid, heldSig(sid));
}

/** Whether `sid` is parked still at `now`; a park whose held notes changed, or whose time came, ends. */
function isParked(sid: string, now: number): boolean {
  const sig = parked.get(sid);
  if (sig === undefined) return false;
  if (sig !== heldSig(sid)) { parked.delete(sid); quietRetryAt.delete(sid); return false; }
  if ((quietRetryAt.get(sid) ?? 0) <= now) { parked.delete(sid); return false; }
  return true;
}

/**
 * The held-notices lap (every SWEEP_MS, always running): a parked target whose time came, whose
 * held notes changed or whose task completed is looked at again, by the cold hold's lap.
 */
async function wakeParked(now: number): Promise<void> {
  if (!parked.size) return;
  let wake = false;
  for (const sid of [...parked.keys()]) {
    if (!isParked(sid, now)) { wake = true; continue; }
    try {
      const { getSessionByClaudeId } = await import('../session-tracker.js');
      const taskId = (await getSessionByClaudeId(sid))?.taskId;
      const { getTask } = await import('../task-manager.js');
      if (!taskId || (await getTask(taskId).catch(() => null))?.phase !== 'COMPLETE') continue;
    } catch {
      continue;
    }
    parked.delete(sid);
    quietRetryAt.delete(sid);
    wake = true;
  }
  if (wake && storeOpened()) void import('./cold-hold.js').then((m) => m.noteQuietHold()).catch(() => {});
}

/** When a target's look or delivery first failed, in a row: past a max hold its senders are told (QUIET_WAITS.failing). */
const failingSince = new Map<string, number>();

type QuietVerdict =
  /** `heldForUser`: why a normal turn may not carry a batch (the task asks the user, or is snoozed): only a quiet turn may. */
  /** `stopped`: no live process; only a normal message (which starts it) can carry what is due. `running`: a turn runs, and a normal message goes into it. */
  | { act: 'deliver'; rec: SessionRecord; target: string; heldForUser?: 'needAction' | 'snoozed'; stopped?: true; running?: true }
  | { act: 'complete' }
  /** `target`: how a sender's tell names it. `atNextTool`: the turn that runs takes it once it is in a tool. */
  | { act: 'wait'; wait: QuietWaitKind; target: string; atNextTool?: true }
  /** Gone, archived or replaced: the held-notices lap moves what waits, or drops it told (whereNow). */
  | { act: 'leave' };

/** How a sender's tell names the target: its task's title, else its task id, else its session. */
function targetName(sid: string, taskId: string | undefined, title: string | undefined): string {
  const t = title?.replace(/\s+/g, ' ').trim().slice(0, 80);
  return t ? `"${t}"` : taskId ? `task ${taskId}` : `session ${sid}`;
}

/**
 * What to do with what the lap watches for `sid`, due now. 'deliver': it could take a message.
 * `noLaterThan` (the lap's): a batch due by then, or full, waits for no tool of a running turn any more.
 */
async function quietVerdict(sid: string, noLaterThan?: number): Promise<QuietVerdict> {
  const { getSessionByClaudeId } = await import('../session-tracker.js');
  const rec = await getSessionByClaudeId(sid);
  if (!rec || rec.archived || rec.supersededBy) return { act: 'leave' };
  const { getTask } = await import('../task-manager.js');
  const task = rec.taskId ? await getTask(rec.taskId).catch(() => null) : null;
  const target = targetName(sid, rec.taskId, task?.title);
  const sw = await import('./engine-switch.js');
  const { heldBySwitch } = await import('./switch-hold.js');
  if (sw.switchingFrom(sid) || sw.movingFrom({ sessionId: sid }) || (rec.taskId && sw.isSwitching(rec.taskId)) || heldBySwitch(rec)) {
    return { act: 'wait', wait: 'switching', target };
  }
  const { joinsTurn, turnRunning } = await import('./cold-hold.js');
  const running = await turnRunning(sid, rec.process_status);
  if (running) {
    let joins = task?.phase === 'COMPLETE' ? 'no' as const : await joinsTurn(rec);
    // The next tool is worth a lap's wait, never the limit: a turn whose tools all end within seconds, or
    // one that reads as running while only its subagents work, offers none (2026-12-24: 22 and 85
    // minutes). Written now, the line is read at the turn's next step, or starts a normal turn of its own.
    // Not once the task is handed back to the user, which reads `working` until its session stops: that
    // turn would take it off their board, so its notes go quietly after this one.
    if (joins === 'at-next-tool' && noLaterThan !== undefined && task?.phase !== 'NEED_ACTION'
      && (batchDue(sid)?.at ?? Infinity) <= noLaterThan) joins = 'now';
    if (joins !== 'now') return { act: 'wait', wait: 'running', target, ...(joins === 'at-next-tool' ? { atNextTool: true as const } : {}) };
  }
  if (task?.phase === 'COMPLETE') return { act: 'complete' };
  // Its task is gone (the record names one the store does not have): never started, nor woken, for a note.
  if (rec.taskId && !task) return { act: 'wait', wait: 'taskGone', target };
  const { isOrgEnabled, isOrgNode } = await import('../org/org-enabled.js');
  if (isOrgNode(task) && !(await isOrgEnabled())) return { act: 'wait', wait: 'orgOff', target };
  if (rec.profile?.areaId && rec.profile.areaRole === 'router') return { act: 'wait', wait: 'router', target };
  if (running) return { act: 'deliver', rec, target, running: true };
  // What the user sees (the derived status, user-status.ts) decides, and a snooze holds it off his board.
  const { snoozedUntil } = await import('../snooze.js');
  const heldForUser = task?.user_status?.state === 'needs' ? 'needAction' as const : task && snoozedUntil(task) ? 'snoozed' as const : undefined;
  // Idle by its record and alive by the runner (a record not yet fixed after its process died reads
  // stopped: only due quiet notes start it, as a normal message). A host's session: its host reports its status.
  const { sessionRunner } = await import('../../providers/claude-code-session.js');
  // `running` with no turn (turnRunning above let it through) is background work between turns: alive.
  const stopped = !(rec.process_status === 'idle' && (rec.host || sessionRunner.holdsLiveSession(sid)))
    && !(rec.process_status === 'running' && sessionRunner.onlyBackgroundRuns(sid));
  // Resumed for notes in a quiet turn, a failed session's error would go unseen (QUIET_WAITS.sessionError).
  if (heldForUser && stopped && rec.process_status === 'error') return { act: 'wait', wait: 'sessionError', target };
  return { act: 'deliver', rec, target, ...(heldForUser ? { heldForUser } : {}), ...(stopped ? { stopped: true as const } : {}) };
}

/**
 * What the lap watches for `sid` waits on for `kind`: op_result says why (a batch held with the
 * notes for `batch`, default `kind`; null: its own clock says it), and each note that waited its
 * reason's tellAfter max holds tells its sender once (tellStillWaiting), unless `mayTell` is false
 * (a failure younger than a max hold). True when a note was marked told (the file is written).
 */
function waitOn(
  sid: string, kind: QuietWaitKind, target: string, now: number, tellBaseMs: number,
  opts: { mayTell?: boolean; batch?: QuietWaitKind | null } = {},
): boolean {
  const batch = opts.batch === undefined ? kind : opts.batch;
  setQuietWaitWhy(sid, { notes: waitWhy(kind), batch: batch === null ? null : waitWhy(batch) });
  const mayTell = opts.mayTell ?? true;
  const { cause, tellAfter } = QUIET_WAITS[kind] as QuietWait;
  if (tellAfter === null || !mayTell) return false;
  return tellStillWaiting(sid, cause, now - tellAfter * tellBaseMs, target, now, now - tellBaseMs) > 0;
}

/**
 * Can a quiet turn carry the batch (sessions/quiet-turn.ts: it moves no phase, marks nothing unread,
 * runs no turn-end hook)? A Claude CLI judged here (or by a host that carries the quiet turn itself,
 * no hand-over of it pending: host-quiet-notes.ts; the host asks this again), between turns, with no prompt open, no other
 * quiet turn and nothing else in its queue (a row in line with it drops the quiet row), nor a parked
 * row its delivery would put back in line ahead of it (session-queue-park.ts unparkRowsAhead: a row
 * waiting for the agent or for its folder). `own`: the kept row the quiet turn is for, already queued
 * (reopenQuietNoteTurns).
 */
export async function quietCarries(rec: SessionRecord, sid: string, own?: string): Promise<boolean> {
  if (rec.lane || rec.provider === 'embedded' || isAcpEngine(rec.engine) || rec.pendingPermission) return false;
  const [{ judgedHereRecords }, { quietTurnKind }, { getQueue, hasRowsRidingAhead }, { isColdHold }, { hostCarriesQuiet }] = await Promise.all([
    import('./judge-of.js'), import('./quiet-turn.js'), import('../session-message-queue.js'), import('./cold-hold.js'), import('./host-quiet-notes.js'),
  ]);
  if (quietTurnKind(sid) || (!judgedHereRecords([rec]).length && !(await hostCarriesQuiet(sid)))) return false;
  const queue = await getQueue(sid);
  if (queue.some((m) => m.id !== own && (m.status === 'pending' || m.status === 'processing' || isColdHold(m)))) return false;
  return !(await hasRowsRidingAhead(sid, queue));
}

/** The words the delivery carries behind the notes: why they go now (a batch's count or time). */
function deliveryNote(why: BatchDueWhy, early: boolean): string {
  if (early) return 'The notes above asked for no reply. Walnut puts them into the turn you run now, which starts no turn of its own. Nothing waits on an answer.';
  return `The notes above asked for no reply. Walnut sends them now, together, because a batch of them ${why === 'batch-count' ? 'reached its number of messages' : 'reached its time'}. Nothing waits on an answer.`;
}

let quietListening = false;

/**
 * A quiet line whose quiet turn ended before it went out (another send, a turn the CLI began by
 * itself, its time ran out) is a normal row now (quiet-turn.ts KEPT_QUIET_ROW_PREFIX): asked to go
 * as one, but for a task held for the user, where it waits for the session's next row. A restart's
 * (its quiet turn forgotten) gets its quiet turn back before the startup recovery drains it
 * (reopenQuietNoteTurns).
 */
async function listenQuietEnds(): Promise<void> {
  if (quietListening) return;
  quietListening = true;
  const qt = await import('./quiet-turn.js');
  qt.addQuietTurnEndListener((end) => {
    if (end.delivered || !end.rowId || !qt.isKeptQuietRowId(end.rowId)) return;
    void (async () => {
      const { getQueue } = await import('../session-message-queue.js');
      if (!(await getQueue(end.sessionId)).some((m) => m.id === end.rowId && m.status === 'pending')) return;
      // A task held for the user (it waits on him, or is snoozed) never gets them as a normal turn:
      // the row stays queued and goes with the session's next message (markProcessing holds it too).
      const { heldForUserNow } = await import('./held-for-user.js');
      if (await heldForUserNow(end.sessionId)) {
        log.session.info('held quiet notes: their quiet turn ended before the line went out; the task is held for the user, so it waits for the next message', { sessionId: end.sessionId, why: end.why });
        return;
      }
      const { bus, EventNames } = await import('../event-bus.js');
      bus.emit(EventNames.SESSION_SEND, { sessionId: end.sessionId, message: '' }, ['session-runner'], { source: HELD_NOTES_SOURCE });
      log.session.info('held quiet notes: their quiet turn ended before the line went out; it goes as a normal message', { sessionId: end.sessionId, why: end.why });
    })().catch((err) => log.session.warn('held quiet notes: a quiet line could not be sent on as a normal one', { sessionId: end.sessionId, error: err instanceof Error ? err.message : String(err) }));
  });
}

/**
 * Deliver a batch that fell due for `sid`, and everything else held for it (it rides), in ONE
 * stored row, taken out of the hold first (in the same tick as the look that found the batch due, so
 * a message sent meanwhile cannot take them and leave an empty wake) and marked told once that row
 * is on disk. As a quiet turn's line when one can carry it (no rider in front of it; never dropped,
 * past its quiet turn a normal row), else as a normal message. A failed send puts them back.
 * 'none': a message carried the batch already.
 */
async function deliverQuiet(sid: string, rec: SessionRecord, quiet: boolean, dueBy: number, pick: BatchPick = 'any'): Promise<'sent' | 'none'> {
  const [{ sendMessageToSession }, { buildWalnutNote }, qt] = await Promise.all([
    import('../session-message-queue.js'), import('../peers/walnut-message-tag.js'), import('./quiet-turn.js'),
  ]);
  if (quiet) await listenQuietEnds();
  // This row is composed here, past the hint pipeline: its fixed words go short by the same record (hints/standing-lines.ts).
  const standing = await (await import('../hints/standing-lines.js')).standingFor(sid);
  // Read again after the awaits, before the take empties the hold: why it goes now. `pick`: what
  // must have fallen due for this send (a stopped session is started for its quiet notes only).
  const due = batchDue(sid, pick);
  if (!due || due.at > dueBy) return 'none';
  const notes = await pendingHeldNotices(sid);
  if (!notes) return 'none';
  const text = standing.swap(notes.text);
  const body = `${text ? `${text}\n\n` : ''}${buildWalnutNote(deliveryNote(due.why, due.at > Date.now() && dueBy === Infinity))}`;
  const rowId = quiet ? `${qt.HELD_NOTES_ROW_PREFIX}${randomUUID()}` : undefined;
  try {
    if (rowId) qt.beginQuietTurn(sid, 'held-notes', HELD_NOTES_SOURCE, Date.now(), rowId);
    const row = await sendMessageToSession(sid, body, {
      source: HELD_NOTES_SOURCE, ...(rec.taskId ? { taskId: rec.taskId } : {}),
      // Notices that ask nothing would ride again: this one goes (sessions/wake-policy.ts rowRides).
      wakeReason: `a batch of quiet notes fell due (${due.why === 'batch-count' ? 'its number of messages' : 'its time'})`,
      ...(rowId ? { messageId: rowId, bare: true, hinted: true } : {}),
    });
    // Off the file before the lap goes on: a crash after the row is stored never sends them twice.
    await notes.markTold(row.id);
    if (row.status !== 'parked') await standing.told(row.message);
    // One line a delivery, so a rule can be read off the log and tuned (quiet notes: 15 min / 10; direction notices: 15 min / 10).
    log.session.info('held quiet notes delivered on their own: a batch fell due', {
      sessionId: sid, why: due.why, notes: due.notes, parts: due.parts, bytes: body.length, quiet: !!rowId, started: rec.process_status !== 'idle',
    });
    return 'sent';
  } catch (err) {
    notes.release();
    if (rowId && qt.quietTurnRow(sid) === rowId) qt.endQuietTurn(sid, 'send-failed');
    throw err;
  }
}

/**
 * Put what is held for `sid` into the turn it runs now, due or not: a script's note as it comes
 * (quiet-notes.ts), or notes that waited for the turn's next tool (tool-running.ts). A turn between
 * tools takes it at its next one; any other target keeps it for the lap, by the rule. Never throws.
 */
export async function joinRunningTurn(sid: string): Promise<void> {
  try {
    if (!storeOpened() || !batchDue(sid)) return;
    const v = await quietVerdict(sid);
    if (v.act === 'wait' && v.atNextTool) wantTool(sid);
    if (v.act !== 'deliver' || !v.running) return;
    setQuietWaitWhy(sid, null);
    await deliverQuiet(sid, v.rec, false, Infinity);
  } catch (err) {
    log.session.warn('held quiet notes: they could not join the running turn; the lap sends them', { sessionId: sid, error: err instanceof Error ? err.message : String(err) });
  }
}

/** A host opens the quiet turn of a lone quiet line the leader sent it (host-quiet-notes.ts), before it queues the row. */
export async function openQuietNoteTurn(sid: string, rowId: string): Promise<void> {
  await listenQuietEnds();
  (await import('./quiet-turn.js')).beginQuietTurn(sid, 'held-notes', HELD_NOTES_SOURCE, Date.now(), rowId);
}

/**
 * The startup recovery, before it drains the queues (claude-code-session.ts): a kept held-notes row
 * still pending from before the restart (its quiet turn, in memory, is gone) gets its quiet turn
 * again, with the same row, when it is the only row waiting and a quiet turn can carry it
 * (quietCarries; never a failed session's, QUIET_WAITS.sessionError). The drain then sends it quiet.
 * One that cannot stays queued: for a task held for the user it waits for the session's next row
 * (session-message-queue.ts markProcessing), for any other it goes as a normal row. Returns the
 * sessions whose quiet turn it opened.
 */
export async function reopenQuietNoteTurns(sessionIds: readonly string[]): Promise<string[]> {
  const [{ getQueue }, { getSessionByClaudeId }, qt] = await Promise.all([
    import('../session-message-queue.js'), import('../session-tracker.js'), import('./quiet-turn.js'),
  ]);
  const opened: string[] = [];
  for (const sid of sessionIds) {
    try {
      const pending = (await getQueue(sid)).filter((m) => m.status === 'pending' || m.status === 'processing');
      const row = pending.length === 1 && qt.isHeldNotesRowId(pending[0]!.id) ? pending[0]! : null;
      if (!row || qt.quietTurnKind(sid)) continue;
      const rec = await getSessionByClaudeId(sid);
      if (!rec || rec.archived || rec.supersededBy || rec.process_status === 'error' || !(await quietCarries(rec, sid, row.id))) continue;
      await listenQuietEnds();
      qt.beginQuietTurn(sid, 'held-notes', HELD_NOTES_SOURCE, Date.now(), row.id);
      opened.push(sid);
    } catch (err) {
      log.session.warn('held quiet notes: a quiet turn could not be opened again after the restart', { sessionId: sid, error: err instanceof Error ? err.message : String(err) });
    }
  }
  if (opened.length) log.session.info('held quiet notes: their quiet turns opened again after the restart', { sessions: opened });
  return opened;
}

/**
 * One look at what the lap watches for `sid`, due now: deliver a batch that fell due, drop (task
 * complete) or wait, as its verdict says. `named`: the target's name for a tell, as soon as it is
 * known. `mayStart`: whether this lap may still start a stopped session (`capped` when it would have).
 * Throws when a store cannot be read or the message cannot be stored (the caller retries it).
 */
async function lookAtQuiet(
  sid: string, now: number, early: number, tellBaseMs: number, mayStart: boolean, named: (target: string) => void,
): Promise<{ changed: boolean; sent: boolean; started?: true; capped?: true }> {
  const v = await quietVerdict(sid, now + HOLD_LAP_MS);
  if (v.act === 'leave') {
    setQuietWaitWhy(sid, null);
    quietRetryAt.set(sid, now + QUIET_RETRY_MS);
    return { changed: false, sent: false };
  }
  if (v.act === 'wait') {
    named(v.target);
    if (v.atNextTool && (batchDue(sid)?.at ?? Infinity) <= now + early) wantTool(sid);
    const changed = waitOn(sid, v.wait, v.target, now, tellBaseMs);
    warnLongWait(sid, v.wait, v.target, now);
    if (!(QUIET_WAITS[v.wait] as QuietWait).soon) retryLater(sid, now);
    return { changed, sent: false };
  }
  if (v.act === 'complete') {
    // Read again after the awaits: a message may have carried them meanwhile. Walnut's riding
    // notices among them stay, with their own age limit (dropRidersOfComplete); its quiet notes go
    // as every quiet note does (the same rule for every held note).
    let changed = false;
    const slot = held.get(sid);
    for (const [key, h] of [...(slot ?? [])]) {
      if (!(h.parts ?? []).some((p) => quietWatched(key, p))) continue;
      slot!.delete(key);
      // A sender's tell held here (this session is the sender's): the notes it told of record it.
      dropParts(sid, h.parts ?? [], key === DROP_TELL_KEY ? DROP_WHY.tellComplete : DROP_WHY.complete, now);
      changed = true;
    }
    if (slot && !slot.size) held.delete(sid);
    log.session.info('held quiet notes not delivered: their target\'s task is complete', { sessionId: sid });
    return { changed, sent: false };
  }
  named(v.target);
  // What goes on its own (goesAlone): the quiet notes by QUIET_NOTE_BATCH, a batched notice by its own rule.
  const dueBy = now + early;
  const isDue = (d: { at: number } | null) => !!d && d.at <= dueBy;
  const batch = batchDue(sid);
  const notesDue = isDue(batchDue(sid, 'notes'));
  if (v.stopped) {
    // A stopped session is started only for quiet notes that fell due (never for a batched notice
    // alone). A task that waits on the user or is snoozed is resumed by the quiet row itself, so the
    // turn it starts is quiet everywhere: no phase moves, nothing is marked unread, nothing is
    // pushed (quiet-turn.ts); one no quiet
    // turn can reach (quietCarries) waits for its next message. Any other task: a normal message.
    const quiet = notesDue && v.heldForUser ? await quietCarries(v.rec, sid) : false;
    const holdFor: QuietWaitKind | undefined = !notesDue ? (!batchDue(sid, 'notes') && batchDue(sid, 'batch') ? 'stoppedBatch' : 'stopped')
      : v.heldForUser && !quiet ? v.heldForUser : undefined;
    if (holdFor) {
      const changed = waitOn(sid, holdFor, v.target, now, tellBaseMs);
      warnLongWait(sid, holdFor, v.target, now);
      warnBatchWait(sid, holdFor, v.target, now);
      retryLater(sid, now);
      return { changed, sent: false };
    }
    if (!mayStart) return { changed: false, sent: false, capped: true };
    setQuietWaitWhy(sid, null);
    return { changed: false, sent: await deliverQuiet(sid, v.rec, quiet, dueBy, 'notes') === 'sent', started: true };
  }
  // Into the turn that runs: a normal message, never a quiet one (it starts no turn).
  if (v.running) {
    if (!isDue(batch)) return { changed: waitOn(sid, 'running', v.target, now, tellBaseMs), sent: false };
    setQuietWaitWhy(sid, null);
    dropWant(sid);
    return { changed: false, sent: await deliverQuiet(sid, v.rec, false, dueBy) === 'sent' };
  }
  // No warning for an idle wait: nothing is wrong, the notes go by their rule (tellStillWaiting logs each tell).
  if (!isDue(batch)) {
    const changed = waitOn(sid, 'idle', v.target, now, tellBaseMs, { batch: null });
    longWaitMark.delete(sid);
    if (batch) retryLater(sid, now); else park(sid, now, tellBaseMs);
    return { changed, sent: false };
  }
  const quiet = await quietCarries(v.rec, sid);
  // A task that waits on the user or is snoozed takes what is due only in a quiet turn (it moves no
  // phase and marks nothing unread); else everything waits for its next message (or the snooze's
  // end), and the notes' senders hear why once due. Notes not due yet wait by their rule.
  const holdFor: QuietWaitKind | undefined = quiet ? undefined : v.heldForUser;
  if (holdFor) {
    const notesWait: QuietWaitKind = notesDue ? holdFor : 'idle';
    const changed = waitOn(sid, notesWait, v.target, now, tellBaseMs, { batch: holdFor });
    if (notesDue) warnLongWait(sid, holdFor, v.target, now);
    warnBatchWait(sid, holdFor, v.target, now);
    retryLater(sid, now);
    return { changed, sent: false };
  }
  setQuietWaitWhy(sid, null);
  return { changed: false, sent: await deliverQuiet(sid, v.rec, quiet, dueBy) === 'sent' };
}

/**
 * One look at what is held for each target that the lap watches (quietWatched: a quiet note, a
 * sender's tell, a batched notice; the cold hold's lap, every minute while
 * any is held). A target is looked at once its quiet notes fall due (the oldest waited 15 minutes,
 * or 10 wait: QUIET_NOTE_BATCH), a batch held for it falls due, or its oldest tell waited
 * COLD_HOLD_MAX_MS (by each part's own `at`, kept on disk, so a restart keeps the clock:
 * held-notices-store.ts quietDueAt). The quiet notes and a batch go on their own when due (goesAlone);
 * a tell and Walnut's riding notices only ride with them or with the target's next message.
 *  - can take a message (idle, its process alive) and something fell due: it and every notice held
 *    for it go in ONE message, through the normal send path (session-message-queue.ts
 *    sendMessageToSession: queued, stored, retried like any), under HELD_NOTES_SOURCE (no person's
 *    input): it wakes once. As a quiet turn when one can carry it (quiet-turn.ts: the task's phase,
 *    unread mark and board do not move; its line is never dropped, and goes as a normal one if its
 *    quiet turn ends first, but for a task held for the user, where it waits for the next message);
 *    else as a normal message, but for a task that waits on the user (NEED_ACTION) or is snoozed,
 *    which keeps everything for its next message (a normal turn would move it on his board);
 *  - can take a message and nothing is due: not woken (IDLE_WAIT_WHY), no warning; with nothing held
 *    that goes by a rule, parked once its senders are told (park: looked at again when something
 *    changes, or IDLE_RECHECK_MS);
 *  - is stopped (no live process): its quiet notes due, ONE message starts it with all of them: a
 *    quiet row for a task that waits on the user or is snoozed (the resume's turn is quiet), when a
 *    quiet turn can carry it (else it waits), a normal one for any other task; never a task that is
 *    gone (QUIET_WAITS.taskGone); a batched notice alone does not start it (STOPPED_WAIT_WHY);
 *  - runs a turn: what is due goes into it as a normal message, inside a tool so it starts no turn, and
 *    with no such tool by the limit, all the same; one it cannot join (QUIET_WAITS.running) keeps them
 *    for its next message, or the first lap after it;
 *  - its task is COMPLETE: not woken; its notes are recorded not delivered (DROP_WHY.complete) and
 *    each sending session is told (dropParts, the drop-tell path);
 *  - the org off for CEO or a VP, a router: not woken;
 *  - is gone or replaced: the held-notices lap moves or drops what waits (whereNow).
 * What still waits says why on its notes (op_result's held_note); a session's note that waited its
 * reason's tellAfter (QUIET_WAITS) tells its sender once it is not delivered yet, and stays held. A
 * look or a delivery that fails is tried again, and once it has failed for a max hold its senders
 * are told (QUIET_WAITS.failing). What waits is looked at again in QUIET_RETRY_MS (or when a batch
 * held with it falls due), or at the next lap while they fell due a short time ago (retryLater). At most
 * QUIET_DELIVERIES_PER_LAP stopped sessions are started per lap; `onCapped` is told when one was left for
 * the next. `early`: what falls due this soon after `now` goes too (cold-hold.ts lapAhead). Resolves
 * to how many targets still hold what it watches, but those parked (the lap runs while any does). Only on the server,
 * which keeps the file.
 */
export async function deliverDueQuietNotes(now = Date.now(), early = 0, onCapped?: () => void): Promise<number> {
  if (!storeOpened()) return 0;
  const loading = storeLoading();
  if (loading) await loading;
  let changed = false;
  let started = 0;
  let capped = false;
  // Due targets, oldest first.
  const due: Array<{ sid: string; oldest: number }> = [];
  for (const sid of [...held.keys()]) {
    const oldest = oldestWatchedAt(sid);
    if (oldest === null) { quietRetryAt.delete(sid); failingSince.delete(sid); parked.delete(sid); longBatchWaitMark.delete(sid); continue; }
    if (isParked(sid, now)) continue;
    if (now + early < (quietDueAt(sid, COLD_HOLD_MAX_MS) ?? Infinity) || (quietRetryAt.get(sid) ?? 0) > now) continue;
    due.push({ sid, oldest });
  }
  due.sort((a, b) => a.oldest - b.oldest);
  for (const { sid, oldest } of due) {
    let target = targetName(sid, undefined, undefined);
    try {
      // A person stopped it: the notes ride their next message, as every held note does (person-stop.ts).
      if (await personStopNow(sid)) { retryLater(sid, now); continue; }
      // The tells' clock is TELL_AFTER_BASE_MS; when things go is COLD_HOLD_MAX_MS (quietDueAt, QUIET_NOTE_BATCH).
      const out = await lookAtQuiet(sid, now, early, TELL_AFTER_BASE_MS, started < QUIET_DELIVERIES_PER_LAP, (t) => { target = t; });
      failingSince.delete(sid);
      if (out.changed) changed = true;
      if (out.sent && out.started) started++;
      if (out.capped) capped = true;
    } catch (err) {
      // Tried again (retryLater), never given up; once it has failed for a max hold its senders hear.
      retryLater(sid, now);
      const since = failingSince.get(sid) ?? now;
      failingSince.set(sid, since);
      // `failingSince` is in memory: the note's own age (on disk) is the backstop across restarts.
      if (waitOn(sid, 'failing', target, now, TELL_AFTER_BASE_MS, { mayTell: now - since >= TELL_AFTER_BASE_MS || now - oldest >= 2 * TELL_AFTER_BASE_MS })) changed = true;
      log.session.warn('held quiet notes: a look or a delivery failed; tried again later', { sessionId: sid, failingForMs: now - since, error: err instanceof Error ? err.message : String(err) });
    }
  }
  if (changed) await persist();
  if (capped) onCapped?.();
  // A parked target needs no lap: the held-notices lap wakes it (wakeParked), or a new note does.
  let holding = 0;
  for (const sid of held.keys()) if (oldestWatchedAt(sid) !== null && !isParked(sid, now)) holding++;
  return holding;
}

/** Test seam: forget the delivery retries. */
export function _resetQuietDelivery(): void {
  longWaitMark.clear();
  longBatchWaitMark.clear();
  quietRetryAt.clear();
  failingSince.clear();
  parked.clear();
}
