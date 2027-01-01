/**
 * A person's Stop keeps the session stopped until a person speaks to it (src/core/sessions/person-stop.ts).
 * This holds for Claude Code and Codex sessions alike: Walnut's own automatic messages, such as the
 * "nothing will wake this session" note, must not wake a stopped session, or it would go on working.
 * The real queue file, session store and bus; the runner itself is not started.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fsp from 'node:fs/promises';
import { createMockConstants } from '../../helpers/mock-constants.js';

vi.mock('../../../src/constants.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/constants.js')>();
  return { ...actual, ...createMockConstants('walnut-person-stop') };
});

import { WALNUT_HOME } from '../../../src/constants.js';
import { sessionRunner } from '../../../src/providers/claude-code-session.js';
import { bus, EventNames } from '../../../src/core/event-bus.js';
import {
  deleteMessage, enqueueMessage, getQueue, removeProcessed, loadQueue, markNextProcessing, markProcessing, resetCache, sendMessageToSession, SendNoLongerWantedError,
} from '../../../src/core/session-message-queue.js';
import { createSessionRecord, getSessionByClaudeId, updateSessionRecord, _resetSessionTrackerForTesting } from '../../../src/core/session-tracker.js';
import { getSessionQueuePayload } from '../../../src/core/sessions/session-extras.js';
import { AFTER_TURN_REASON, PERSON_STOP_REASON } from '../../../src/core/relay-fates.js';
import { sweepColdHolds, stopColdHold } from '../../../src/core/sessions/cold-hold.js';
import { sendQueuedNow } from '../../../src/core/sessions/send-now.js';
import { _clearHeldNotices } from '../../../src/core/sessions/held-notices.js';
import {
  carryPersonStop, endPersonStop, endsPersonStop, GO_ON_SOURCES, heldByPersonStop, markPersonStop, personStopNow, undoPersonStop, _resetPersonStopForTesting,
} from '../../../src/core/sessions/person-stop.js';
import { noteNothingWakes, _resetNothingWakesForTesting } from '../../../src/core/sessions/nothing-wakes.js';
import { queuedEventRow, wakeKey, wakeRowId } from '../../../src/core/sessions/event-rows.js';
import { _resetJudgeOfForTesting, noteHostJudged } from '../../../src/core/sessions/judge-of.js';
import { AUTOMATED_SEND_SOURCE } from '../../../src/core/sessions/stand-in-client.js';

const SID = 'cccccccc-1111-4222-8333-777777777777';
const OTHER = 'dddddddd-1111-4222-8333-777777777777';

let kicks: string[] = [];
const stopped = () => markPersonStop(SID, 'person', 'turn');
/** The words sent, without the hint blocks a send may put around them. */
const WORDS = ['Carry on with step two', 'Carry on', 'Do step three instead', 'And step four', 'The check fired', 'Your background command ended',
  'Time to look again', 'A new way in that never heard of a Stop'];
const wordsOf = (message: string) => WORDS.find((w) => message.includes(w)) ?? message;
const rows = async () => (await getQueue(SID)).map((m) => ({ text: wordsOf(m.message), status: m.status, reason: m.parkedReason }));
const handOut = async () => (await markProcessing(SID)).map((m) => wordsOf(m.message));

beforeEach(async () => {
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true });
  await fsp.mkdir(WALNUT_HOME, { recursive: true });
  resetCache();
  _clearHeldNotices();
  _resetSessionTrackerForTesting();
  _resetPersonStopForTesting();
  _resetNothingWakesForTesting();
  kicks = [];
  vi.spyOn(sessionRunner, 'isTurnRunning').mockReturnValue(false);
  await createSessionRecord(SID, 't-stop', 'Acme', '/tmp', { initialProcessStatus: 'idle' });
  bus.subscribe('person-stop-test', (e) => {
    if (e.name === EventNames.SESSION_SEND) kicks.push(`${(e.data as { sessionId: string }).sessionId === SID ? 'it' : 'other'}:${e.source}`);
  }, { global: true, interest: [EventNames.SESSION_SEND] });
});

afterEach(async () => {
  stopColdHold();
  _resetJudgeOfForTesting();
  bus.unsubscribe('person-stop-test');
  vi.restoreAllMocks();
  resetCache();
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {});
});

describe('a session a person stopped', () => {
  it('holds what other tasks, triggers and ended commands send, says why, and starts nothing', async () => {
    await stopped();
    for (const [source, text] of [
      ['peer', 'Carry on with step two'],
      ['cron', 'The check fired'],
      ['background-work-ended', 'Your background command ended'],
    ]) await sendMessageToSession(SID, text, { source, taskId: 't-stop' });
    expect(await rows()).toEqual(['Carry on with step two', 'The check fired', 'Your background command ended']
      .map((text) => ({ text, status: 'parked', reason: PERSON_STOP_REASON })));
    expect(kicks).toEqual([]);
    expect(await handOut()).toEqual([]);
    const shown = await getSessionQueuePayload(SID);
    expect(JSON.stringify(shown)).toContain('you stopped this session');
  });

  it('goes on with the person\'s next words, and what waited goes in with them', async () => {
    await stopped();
    await sendMessageToSession(SID, 'Carry on with step two', { source: 'peer', taskId: 't-stop' });
    await sendMessageToSession(SID, 'Do step three instead', { source: 'ui', taskId: 't-stop' });
    expect(await personStopNow(SID)).toBeNull();
    expect((await getSessionByClaudeId(SID))?.personStop).toBeUndefined();
    expect(kicks).toContain('it:ui');
    // One line, the person's words first (person-words-first.ts).
    expect(await handOut()).toEqual(['Do step three instead', 'Carry on with step two']);
    // From here it is an ordinary session: a note starts a turn again.
    await sendMessageToSession(SID, 'And step four', { source: 'peer', taskId: 't-stop' });
    expect((await rows()).at(-1)).toMatchObject({ text: 'And step four', status: 'pending' });
  });

  it('an engine that takes one message a turn (Codex) gets the person\'s words before what waited', async () => {
    await stopped();
    await sendMessageToSession(SID, 'Carry on with step two', { source: 'peer', taskId: 't-stop' });
    await sendMessageToSession(SID, 'Do step three instead', { source: 'ui', taskId: 't-stop' });
    const [first] = await markNextProcessing(SID);
    expect(wordsOf(first!.message)).toBe('Do step three instead');
    await deleteMessage(SID, first!.id);
    await removeProcessed(SID, [first!.id]);
    expect((await markNextProcessing(SID)).map((m) => wordsOf(m.message))).toEqual(['Carry on with step two']);
  });

  it('a send that only says "go on" is not made, and Walnut\'s own reminder is not even tried', async () => {
    await stopped();
    for (const source of GO_ON_SOURCES) {
      await expect(sendMessageToSession(SID, 'Continue', { source, taskId: 't-stop' })).rejects.toBeInstanceOf(SendNoLongerWantedError);
    }
    expect(await getQueue(SID)).toEqual([]);
    const send = vi.fn();
    const at = new Date().toISOString();
    const told = await noteNothingWakes('t-stop', SID, { state: 'working', at } as never, async () => ({ holds: true, unwaking: [] }) as never, { send } as never);
    expect(told).toBe(false);
    expect(send).not.toHaveBeenCalled();
  });

  it('Walnut\'s own reminder is not sent to a session another task stopped, nor to one nobody is known to have stopped', async () => {
    const send = vi.fn(async () => undefined);
    const ask = () => noteNothingWakes('t-stop', SID, { state: 'working', at: new Date().toISOString() } as never, async () => ({ holds: true, unwaking: [] }) as never, { send } as never);
    for (const by of ['task:mk1', 'unknown']) {
      _resetNothingWakesForTesting();
      await updateSessionRecord(SID, { process_status: 'stopped', status_reason: 'expected_teardown', status_changed_by: 'system', endCause: { by, why: 'asked' } });
      expect(await ask()).toBe(false);
    }
    await updateSessionRecord(SID, { endCause: undefined, status_reason: 'process_exited_no_result', status_changed_by: 'daemon' });
    expect(await ask()).toBe(true);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('the hand-out gives it nothing even when a row got into the queue past every send', async () => {
    await stopped();
    await enqueueMessage(SID, 'A new way in that never heard of a Stop');
    expect(await handOut()).toEqual([]);
    expect(await markNextProcessing(SID)).toEqual([]);
    expect(await rows()).toEqual([{ text: 'A new way in that never heard of a Stop', status: 'parked', reason: PERSON_STOP_REASON }]);
  });

  it('stays stopped across a restart, a late status write and the hold sweep', async () => {
    await stopped();
    await sendMessageToSession(SID, 'Carry on', { source: 'peer', taskId: 't-stop' });
    await updateSessionRecord(SID, { process_status: 'running' });
    await updateSessionRecord(SID, { process_status: 'idle', status_reason: 'turn_complete' as never });
    resetCache();
    _resetSessionTrackerForTesting();
    _resetPersonStopForTesting();
    await loadQueue();
    await sweepColdHolds(Date.now() + 24 * 3_600_000);
    expect(await personStopNow(SID)).not.toBeNull();
    expect(kicks).toEqual([]);
    expect(await rows()).toEqual([{ text: 'Carry on', status: 'parked', reason: PERSON_STOP_REASON }]);
  });

  it('a repeated wake waits as one row, not one for each time', async () => {
    await stopped();
    const key = wakeKey('recheck', SID);
    await sendMessageToSession(SID, 'Time to look again', { source: 'cron', taskId: 't-stop', messageId: await wakeRowId(SID, key) });
    const first = await queuedEventRow(SID, key);
    expect(first?.parkedReason).toBe(PERSON_STOP_REASON);
    expect(await wakeRowId(SID, key)).toBe(first!.id);
    await sendMessageToSession(SID, 'Time to look again', { source: 'cron', taskId: 't-stop', messageId: await wakeRowId(SID, key) });
    expect(await rows()).toHaveLength(1);
  });

  it('Send now by a person is their word; by an agent or a client repeating itself it changes nothing', async () => {
    await stopped();
    await sendMessageToSession(SID, 'Carry on', { source: 'peer', taskId: 't-stop' });
    const [row] = await getQueue(SID);
    await sendQueuedNow({ messageId: row.id, sessionId: SID, source: 'peer', unpark: true });
    await sendQueuedNow({ messageId: row.id, sessionId: SID, source: 'ui', unpark: false });
    expect(await personStopNow(SID)).not.toBeNull();
    expect(await handOut()).toEqual([]);
    await sendQueuedNow({ messageId: row.id, sessionId: SID, source: 'ui', unpark: true });
    expect(await personStopNow(SID)).toBeNull();
    expect(await handOut()).toEqual(['Carry on']);
  });
});

describe('a stop that is over lets everything go', () => {
  it('a client that repeats its own send (a lost answer) is no word of the person', async () => {
    await stopped();
    await enqueueMessage(SID, 'Carry on', { userUuid: '11111111-1111-4111-8111-111111111111', sentBy: 'person' });
    await markProcessing(SID);
    kicks = [];
    const { sameSendSettled } = await import('../../../src/core/sessions/send-once.js');
    const again = { sessionId: SID, userUuid: '11111111-1111-4111-8111-111111111111', message: 'Carry on', source: 'ui' };
    await sameSendSettled({ ...again, autoResend: true });
    expect(await personStopNow(SID)).not.toBeNull();
    expect(kicks).toEqual([]);
    await sameSendSettled({ ...again, autoResend: false });
    expect(await personStopNow(SID)).toBeNull();
    expect(kicks).toEqual(['it:ui']);
  });

  it('a person who speaks while a hand-out holds the row still gets it out', async () => {
    await stopped();
    await enqueueMessage(SID, 'Carry on', { sentBy: 'person' });
    const first = markProcessing(SID);
    await endPersonStop(SID, 'a message');
    const got = [...(await first), ...(await markProcessing(SID))].map((m) => wordsOf(m.message));
    expect(got).toEqual(['Carry on']);
  });

  it('what a hold keeps goes by itself once the stop is over, whoever ended it', async () => {
    await stopped();
    await enqueueMessage(SID, 'Carry on', { sentBy: 'person' });
    await markProcessing(SID);
    await endPersonStop(SID, 'its host refused the stop');
    kicks = [];
    await sweepColdHolds();
    expect(kicks).toHaveLength(1);
    expect(await handOut()).toEqual(['Carry on']);
  });

  it('an agent cannot Retry it, which could open a new session for the same work', async () => {
    await updateSessionRecord(SID, { process_status: 'stopped' });
    await stopped();
    const { retrySession } = await import('../../../src/core/sessions/session-lifecycle.js');
    await expect(retrySession(SID)).rejects.toMatchObject({ statusCode: 409 });
    expect(await personStopNow(SID)).not.toBeNull();
  });

  it('the host that judges it hears that the person spoke with the next send, whatever its source', async () => {
    const stop = { id: 'stop-1', at: new Date().toISOString(), by: 'person' as const, how: 'turn' as const };
    await updateSessionRecord(SID, { personStop: stop });
    noteHostJudged(SID, 'devbox');
    await endPersonStop(SID, 'a Retry');
    const { spokenStop } = await import('../../../src/core/sessions/person-stop.js');
    expect(spokenStop(SID)).toBe('stop-1');
  });
});

describe('a stop that did not happen', () => {
  it('a refused stop of the whole session leaves the stop of its turn before it, and what that held', async () => {
    await stopped();
    const first = await personStopNow(SID);
    await sendMessageToSession(SID, 'Carry on', { source: 'peer', taskId: 't-stop' });
    await markPersonStop(SID, 'person', 'session');
    expect((await personStopNow(SID))?.id).not.toBe(first!.id);
    expect(await undoPersonStop(SID, 'its host refused the stop')).toBe('stands');
    expect(await personStopNow(SID)).toEqual(first);
    await sweepColdHolds();
    expect(await rows()).toEqual([{ text: 'Carry on', status: 'parked', reason: PERSON_STOP_REASON }]);
  });

  it('with no stop before it, its mark goes', async () => {
    await markPersonStop(SID, 'person', 'session');
    expect(await undoPersonStop(SID, 'its host refused the stop')).toBe('over');
    expect(await personStopNow(SID)).toBeNull();
    expect(await undoPersonStop(SID, 'its host refused the stop')).toBe('none');
  });

  it('a row let go at the turn\'s end, as Stop is pressed, does not end the stop', async () => {
    await enqueueMessage(SID, 'Carry on', { id: 'qm-after', sentBy: 'person', heldReason: AFTER_TURN_REASON });
    await stopped();
    expect(await sendQueuedNow({ messageId: 'qm-after', sessionId: SID, source: 'mobile', unpark: true, atTurnEnd: true })).toMatchObject({ sent: false });
    expect(await personStopNow(SID)).not.toBeNull();
    expect(kicks).toEqual([]);
  });
});

describe('whose stop it is', () => {
  it('a session nobody stopped gets everything as before', async () => {
    await sendMessageToSession(SID, 'Carry on', { source: 'peer', taskId: 't-stop' });
    expect(kicks).toEqual(['it:peer']);
    expect(await handOut()).toEqual(['Carry on']);
  });

  it('a test browser\'s message ends a test browser\'s stop, never the user\'s', () => {
    const at = new Date().toISOString();
    expect(endsPersonStop({ id: '1', at, by: 'person', how: 'turn' }, AUTOMATED_SEND_SOURCE)).toBe(false);
    expect(endsPersonStop({ id: '1', at, by: 'stand-in', how: 'turn' }, AUTOMATED_SEND_SOURCE)).toBe(true);
    expect(endsPersonStop({ id: '1', at, by: 'stand-in', how: 'turn' }, 'peer')).toBe(false);
    for (const source of ['ui', 'mobile', 'cli', 'api-v1', 'chat']) {
      expect(endsPersonStop({ id: '1', at, by: 'person', how: 'turn' }, source), source).toBe(true);
    }
  });

  it('a task moved to another session by Walnut takes its stop along', async () => {
    await createSessionRecord(OTHER, 't-other', 'Acme', '/tmp', { initialProcessStatus: 'idle' });
    await stopped();
    await carryPersonStop((await getSessionByClaudeId(SID))!, OTHER);
    expect(await personStopNow(OTHER)).toMatchObject({ by: 'person', how: 'turn' });
  });

  it('a Stop pressed while a person\'s word is being taken is a new one and stands', async () => {
    await stopped();
    const first = (await personStopNow(SID))!;
    await endPersonStop(SID, 'a message');
    await stopped();
    const second = (await personStopNow(SID))!;
    expect(second.id).not.toBe(first.id);
  });

  it('on the leader, a host-run session\'s old copy no longer counts once a person spoke here', async () => {
    const stop = { id: 'stop-1', at: new Date().toISOString(), by: 'person' as const, how: 'turn' as const };
    await updateSessionRecord(SID, { personStop: stop });
    noteHostJudged(SID, 'devbox');
    expect(await personStopNow(SID)).toEqual(stop);
    expect(await endPersonStop(SID, 'a message')).toBe(true);
    // The host's own copy still names it; a new Stop there has a new id.
    expect(heldByPersonStop({ claudeSessionId: SID, personStop: stop })).toBeNull();
    expect(heldByPersonStop({ claudeSessionId: SID, personStop: { ...stop, id: 'stop-2' } })).not.toBeNull();
  });
});
