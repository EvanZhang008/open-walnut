/**
 * A person pressed Stop: the session stays stopped until a person speaks to it again (2026-12-27, a
 * clean install of 0.6.53: the user stopped a Codex session at 15:22:46, Walnut's own "nothing will wake
 * this session" note went in at 15:26:51, and it went on and committed code; a Claude Code session did
 * the same). A Stop of the running turn left nothing on the record that said a person made it, so every
 * reminder, trigger, clock, ended command and recovery woke the session as if it had only paused.
 *
 *   Stop (web, phone, "stop the session")  ──► SessionRecord.personStop, before anything is interrupted
 *   any send that is not a person's        ──► held in the queue (PERSON_STOP_REASON), shown there with why;
 *                                              its sender is told. Nothing is dropped
 *   a send that only says "go on"          ──► not made (GO_ON_SOURCES): there is no word of anyone in it
 *   a person speaks (a message, a letter's answer, Send now, Retry)
 *                                          ──► the mark goes, and what was held goes in with their words
 *
 * Why other tasks' messages and fired triggers wait instead of waking it: whoever sent them cannot know
 * the person stopped the work, and a lead that says "carry on" is exactly what the person stopped. Why
 * they are kept: they are someone's words, and the person decides with them in view.
 *
 * A stop an older companion relays without saying who pressed it ('unknown', session-controls.ts) is held the
 * same: it may have been the person's, and a session they stopped is never started again without their word.
 *
 * A stop nobody pressed (a reboot, a crash, a time limit, an engine switch, another task's task_stop) sets
 * no mark, so what brings such a session back is as it was.
 *
 * Where it is held: ONE judgment, heldByPersonStop, asked at the two places every turn passes: the send
 * (session-message-queue.ts sendMessageToSession, and the runner's SESSION_SEND for a kick with no words)
 * and the queue's hand-out to the CLI (markProcessing, markNextProcessing). The hand-out gives a stopped
 * session nothing whoever asks, so a new way of waking a session is held without knowing this file exists
 * (tests/core/sessions/person-stop-guard.test.ts). What a CLI starts by itself (a background command that
 * ends, a wakeup, a /loop) ends with its process: such a Stop ends the process (claude-code-session.ts
 * interruptTurnInPlace).
 *
 * The mark is the row's judge's to write (session-row-owner.ts). On the leader a host-run session's mark
 * is the host's copy, so a person's word there is remembered here (`ended`) until the copy says so too.
 */
import { randomUUID } from 'node:crypto';
import { log } from '../../logging/index.js';
import type { SessionRecord } from '../types.js';
import { AUTOMATED_SEND_SOURCE, isPersonSource, TEST_RUN_SEND_SOURCE } from './send-sent-by.js';

/** Who made a turn stop (SessionInterruptEvent.stoppedBy): only the first two keep the session stopped. */
export type StoppedBy = 'person' | 'stand-in' | 'agent' | 'walnut';
export type PersonStop = NonNullable<SessionRecord['personStop']>;

/**
 * Sends of Walnut's own whose only content is "go on": after a person's Stop they say nothing, now or
 * later, so they are not kept. Everything else is held. A new source is held unless it is added here.
 */
export const GO_ON_SOURCES: ReadonlySet<string> = new Set([
  'nothing-wakes', 'auto-continue', 'auto-recover', 'idle-compact', 'context-compact',
]);

/** Stops whose session a person spoke to since, by session: a host-run session's copy still names them. */
const ended = new Map<string, string>();
const ENDED_MAX = 2_000;

/** The one judgment: a person stopped this session and nobody spoke to it since. */
export function heldByPersonStop(row: Pick<SessionRecord, 'claudeSessionId' | 'personStop'> | null | undefined): PersonStop | null {
  const stop = row?.personStop;
  return stop && ended.get(row!.claudeSessionId) !== stop.id ? stop : null;
}

/**
 * The session's row: an id its provider replaced is kept a moment as a redirect, and the mark is written on the row
 * it names (session-tracker.ts rowToUpdate), so it is read there too.
 */
async function rowNow(sessionId: string): Promise<SessionRecord | null> {
  const tracker = await import('../session-tracker.js');
  let row = await tracker.getSessionByClaudeId(sessionId);
  const seen = new Set<string>();
  for (;;) {
    const to = row?.archived ? tracker.getAcpIdentityReplacementTarget(row) : null;
    const next = to && !seen.has(to) ? await tracker.getSessionByClaudeId(to) : null;
    if (!next) return row;
    seen.add(to!);
    row = next;
  }
}

/** heldByPersonStop on the record as it is now; a record that cannot be read holds nothing. */
export async function personStopNow(sessionId: string): Promise<PersonStop | null> {
  return heldByPersonStop(await rowNow(sessionId).catch(() => null));
}

/**
 * A send of `source` is the word a stop waits for: a person's. A browser under automation or a test
 * run ends only a stop such a client made, never the user's own.
 */
export function endsPersonStop(stop: PersonStop, source: string | undefined): boolean {
  if (isPersonSource(source) || source === 'web-ui-retry') return true;
  return stop.by === 'stand-in' && (source === AUTOMATED_SEND_SOURCE || source === TEST_RUN_SEND_SOURCE);
}

/** Whether a stop so made keeps the session stopped. */
export function keepsStopped(by: StoppedBy | undefined): by is 'person' | 'stand-in' {
  return by === 'person' || by === 'stand-in';
}

/** The stop of a turn that a stop of the whole session is put over. */
const turnUnder = (stop: PersonStop | null): PersonStop['over'] => (stop?.how === 'turn' ? { id: stop.id, at: stop.at, by: stop.by } : stop?.over);

/**
 * Write the mark. Called before the stop acts, so nothing the stopped turn's end sets off gets in. Returns the mark's id,
 * which its stop keeps (stopRequest.hold), or undefined when the session was stopped whole before and still waits: that
 * mark stands, with this press as its newest, and a second stop that does not happen takes nothing from it.
 */
export async function markPersonStop(sessionId: string, by: PersonStop['by'], how: PersonStop['how']): Promise<string | undefined> {
  const { judgeOf } = await import('./judge-of.js');
  // Its host writes it when the stop gets there (the same handler, on that host).
  if (judgeOf(sessionId) === 'host') return undefined;
  const { updateSessionRecordConditionally } = await import('../session-tracker.js');
  // The whole session stopped after its turn was: a host that refuses the second leaves the first (undoPersonStop).
  const held = how === 'session' ? await personStopNow(sessionId) : null;
  const at = new Date().toISOString();
  const over = turnUnder(held);
  const mine: PersonStop = { id: randomUUID(), at, by, how, ...(over ? { over } : {}) };
  const personStop = held?.how === 'session' ? pressedAgain(held, at, by) : mine;
  await updateSessionRecordConditionally(sessionId, { personStop }, () => true, { judgeStub: true });
  log.session.info('a person stopped the session: it waits for a person\'s word', { sessionId, how, by });
  // Its host writes same-host messages into it by its own copy: that copy goes now, not with the next event.
  (await import('../host-slice-sync.js')).pushHostSliceForSession(sessionId);
  return personStop === mine ? mine.id : undefined;
}

/** A mark that stands, pressed again at `at`: a person's own press makes it theirs. */
const pressedAgain = (held: PersonStop, at: string, by: PersonStop['by']): PersonStop => ({ ...held, at, ...(by === 'person' ? { by } : {}) });

/**
 * A person ended this session's turn, or stopped it whole (`how`), through the companion while this Mac was
 * away: the same mark, under the id and time of that press. A whole stop's goes again when the session is
 * found to have gone on since (session-stop.ts confirm). False when it stands already, or he stopped the
 * session here since. One that stopped it whole before stands, as in markPersonStop. What waits in the queue says nothing of it: a message sent before the press can be
 * queued here after it.
 */
export async function keepPersonStopMadeAway(sessionId: string, stop: { id: string; at: string; by?: PersonStop['by']; how?: PersonStop['how'] }): Promise<boolean> {
  if ((await import('./judge-of.js')).judgeOf(sessionId) === 'host') return false;
  const { updateSessionRecordConditionally } = await import('../session-tracker.js');
  const how = stop.how ?? 'turn', by = stop.by ?? 'person';
  const held = how === 'session' ? await personStopNow(sessionId) : null, over = turnUnder(held);
  const personStop: PersonStop = held?.how === 'session' ? pressedAgain(held, stop.at, by) : { id: stop.id, at: stop.at, by, how, ...(over ? { over } : {}) };
  const kept = await updateSessionRecordConditionally(sessionId, { personStop },
    (row) => !row.personStop || (row.personStop.id !== stop.id && Date.parse(row.personStop.at) < Date.parse(stop.at)), { judgeStub: true }) !== null;
  if (kept) {
    log.session.info('a person stopped the session through the companion: it waits for a person\'s word', { sessionId, stopId: stop.id, at: stop.at });
    (await import('../host-slice-sync.js')).pushHostSliceForSession(sessionId);
  }
  return kept;
}

/** The stop of this session a person's word ended here: a host that judges it hears of it with the next send (SessionSendEvent.personSpoke). */
export function spokenStop(sessionId: string): string | undefined { return ended.get(sessionId); }

/** The task went on in another session (`to`) by something other than a person's hand: the stop goes along. */
export async function carryPersonStop(from: SessionRecord, to: string): Promise<void> {
  const stop = heldByPersonStop(from);
  if (!stop) return;
  // A session its host judges: the host writes it (one on an older Walnut refuses, and nothing else happens there).
  if ((await import('./judge-of.js')).judgeOf(to) === 'host') await (await import('./host-judged-controls.js')).onJudgingHost(to, 'keepPersonStop', [stop.by, stop.how]);
  else await markPersonStop(to, stop.by, stop.how);
}

/** A person spoke to it (or its stop did not happen): the mark goes. What it held goes out with the caller's send. */
export async function endPersonStop(sessionId: string, why: string): Promise<boolean> {
  const { updateSessionRecordConditionally } = await import('../session-tracker.js');
  const row = await rowNow(sessionId).catch(() => null);
  const stop = heldByPersonStop(row);
  if (!stop) return false;
  // Under the id it has now too, when its provider replaced the one it was spoken to by.
  for (const id of new Set([sessionId, row!.claudeSessionId])) {
    if (ended.size >= ENDED_MAX) ended.delete(ended.keys().next().value!);
    ended.set(id, stop.id);
  }
  const { judgeOf } = await import('./judge-of.js');
  if (judgeOf(sessionId) !== 'host') {
    // Only this stop: one pressed meanwhile is a new one and stands.
    await updateSessionRecordConditionally(sessionId, { personStop: undefined }, (row) => row.personStop?.id === stop.id, { judgeStub: true });
  }
  log.session.info('a person\'s stop is over', { sessionId, why, stoppedAt: stop.at });
  // Whoever ended it sends what it held; the sweep is there for a word that sends nothing itself.
  (await import('./cold-hold.js')).noteColdHold(sessionId);
  (await import('../host-slice-sync.js')).pushHostSliceForSession(sessionId);
  return true;
}

/**
 * The whole-session stop did not happen: its mark goes, and what it held may go. A turn's stop it was
 * pressed over stands again ('stands'): the person ended that turn, and has not spoken since. `id`: the
 * mark that stop put there; any other is another stop's, and stands.
 */
export async function undoPersonStop(sessionId: string, why: string, id?: string): Promise<'over' | 'stands' | 'none'> {
  const stop = await personStopNow(sessionId);
  // A turn's stop is not the one refused (another task's was, or this ran already): it stands.
  if (stop?.how === 'turn' || (stop && id && stop.id !== id)) return 'stands';
  if (!stop?.over) return await endPersonStop(sessionId, why) ? 'over' : 'none';
  const { updateSessionRecordConditionally } = await import('../session-tracker.js');
  const personStop: PersonStop = { ...stop.over, how: 'turn' };
  await updateSessionRecordConditionally(sessionId, { personStop }, (row) => row.personStop?.id === stop.id, { judgeStub: true });
  log.session.info('a person\'s stop is over; the stop of its turn before it stands', { sessionId, why, stoppedAt: stop.over.at });
  (await import('../host-slice-sync.js')).pushHostSliceForSession(sessionId);
  return 'stands';
}

/**
 * May a send of `source` start work in this session now? A person's word ends the stop and goes; any
 * other is held while it stands. Null: go. `row`: the record the caller read this moment, so it is not read again.
 */
export async function personStopHolds(
  sessionId: string, source: string | undefined, row?: SessionRecord | null,
): Promise<PersonStop | null> {
  // An archived row may be a replaced id's redirect, which holds no mark of its own.
  const stop = row === undefined || row?.archived ? await personStopNow(sessionId) : heldByPersonStop(row);
  if (!stop) return null;
  if (!endsPersonStop(stop, source)) return stop;
  await endPersonStop(sessionId, `a message (${source})`);
  return null;
}

/** personStopHolds for a button with no message behind it (Continue now): `by` pressed it. Null: go. */
export async function personStopHoldsPress(sessionId: string, by: StoppedBy, what: string): Promise<PersonStop | null> {
  const stop = await personStopNow(sessionId);
  if (!stop || (by !== 'person' && !(by === 'stand-in' && stop.by === 'stand-in'))) return stop;
  await endPersonStop(sessionId, what);
  return null;
}

/** Test seam. */
export function _resetPersonStopForTesting(): void { ended.clear(); }
