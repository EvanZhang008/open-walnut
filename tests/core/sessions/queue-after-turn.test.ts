/**
 * A message lined up for AFTER the running turn (src/core/sessions/queue-after-turn.ts):
 * held in the durable queue while the turn runs, shown as an ordinary pending row,
 * editable and withdrawable until then, and sent as the next turn (one row at a time)
 * when the turn ends. A Stop that comes after the hold sets the row aside instead.
 *
 * Real queue file and real bus; only the runner's "is a turn running" answer is scripted.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fsp from 'node:fs/promises';
import { createMockConstants } from '../../helpers/mock-constants.js';

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-queue-after-turn'));

import { SESSION_QUEUE_FILE, WALNUT_HOME } from '../../../src/constants.js';
import { sessionRunner } from '../../../src/providers/claude-code-session.js';
import { bus, EventNames } from '../../../src/core/event-bus.js';
import {
  resetCache, sendMessageToSession, getQueue, editMessage, deleteMessage, enqueueMessage,
} from '../../../src/core/session-message-queue.js';
import { createSessionRecord, getSessionByClaudeId, updateSessionRecord } from '../../../src/core/session-tracker.js';
import { getSessionQueuePayload } from '../../../src/core/sessions/session-extras.js';
import { COLD_HOLD_REASON, STOP_PARKED_REASON } from '../../../src/core/relay-fates.js';
import { releaseAndSend } from '../../../src/core/sessions/cold-hold.js';
import { sendSourceReopensTerminal } from '../../../src/core/phase.js';
import { withTestRun } from '../../../src/core/test-run.js';
import { withAutomatedClient } from '../../../src/core/sessions/automated-client.js';
import {
  AFTER_TURN_REASON, isAfterTurnHold, presentAfterTurn, releaseAfterTurn, setAsideAfterTurnHolds,
  startQueueAfterTurn, stopQueueAfterTurn,
} from '../../../src/core/sessions/queue-after-turn.js';

const running = new Set<string>();
/** The turn starts/ends for the runner and, where the session has a record, for its status too. */
async function startTurn(sid: string): Promise<void> {
  running.add(sid);
  if (await getSessionByClaudeId(sid)) await updateSessionRecord(sid, { process_status: 'running' });
}
async function endTurn(sid: string): Promise<void> {
  running.delete(sid);
  if (await getSessionByClaudeId(sid)) await updateSessionRecord(sid, { process_status: 'idle' });
}
let sends: Array<{ sessionId: string; interrupt?: boolean; endsWait?: boolean; source: string }> = [];

beforeEach(async () => {
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true });
  await fsp.mkdir(WALNUT_HOME, { recursive: true });
  resetCache();
  running.clear();
  sends = [];
  vi.spyOn(sessionRunner, 'isTurnRunning').mockImplementation((sid: string) => running.has(sid));
  bus.subscribe('test-after-turn-sends', (e) => {
    if (e.name !== EventNames.SESSION_SEND) return;
    const d = e.data as { sessionId: string; interrupt?: boolean; endsWait?: boolean };
    sends.push({ sessionId: d.sessionId, interrupt: d.interrupt, ...(d.endsWait ? { endsWait: true } : {}), source: e.source });
  }, { global: true, interest: [EventNames.SESSION_SEND] });
});

afterEach(async () => {
  stopQueueAfterTurn();
  bus.unsubscribe('test-after-turn-sends');
  vi.restoreAllMocks();
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {});
});

async function waitFor(what: string, ok: () => Promise<boolean> | boolean, ms = 6000): Promise<void> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await ok()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`timed out waiting for ${what}`);
}

const hold = (sid: string, text: string, extra?: Record<string, unknown>) =>
  sendMessageToSession(sid, text, { source: 'mobile', afterTurn: true, ...extra });

describe('a send lined up for after the turn', () => {
  // sessions/voice-aside.ts reads it: such a message is not one the running turn is about to read.
  it('its queued fact says it waits for the end of the turn, a plain send during the turn does not', async () => {
    running.add('s0');
    const facts: unknown[] = [];
    bus.subscribe('test-after-turn-facts', (e) => { facts.push((e.data as { afterTurn?: true }).afterTurn); }, { global: true, interest: [EventNames.SESSION_MESSAGE_QUEUED] });
    try {
      await hold('s0', 'then do this');
      await sendMessageToSession('s0', 'and this now', { source: 'mobile' });
    } finally { bus.unsubscribe('test-after-turn-facts'); }
    expect(facts).toEqual([true, undefined]);
  });

  it('is held, parked under its reason, while a turn runs: nothing is written to the CLI', async () => {
    running.add('s1');
    const row = await hold('s1', 'then do this');
    expect(row.status).toBe('parked');
    expect(row.parkedReason).toBe(AFTER_TURN_REASON);
    expect(isAfterTurnHold(row)).toBe(true);
    expect(sends).toEqual([]);
  });

  it('goes straight out when no turn runs (nothing to wait for)', async () => {
    const row = await hold('s2', 'idle send');
    expect(row.status).toBe('pending');
    expect(sends.map((s) => s.sessionId)).toEqual(['s2']);
  });

  it('is held during a turn only the session record knows (the one a launch prompt started)', async () => {
    await createSessionRecord('s2b', 'task-2b', 'proj', '/tmp', { initialProcessStatus: 'running' });
    // The runner has no queued row to deliver for this turn: only the record says it runs.
    const row = await hold('s2b', 'while the first turn runs');
    expect(row.status).toBe('parked');
    expect(row.parkedReason).toBe(AFTER_TURN_REASON);
    expect(sends).toEqual([]);
    await updateSessionRecord('s2b', { process_status: 'idle' });
    expect(await releaseAfterTurn('s2b', { viaEvent: true })).toBe('released');
  });

  it('is not held while the turn waits on a permission prompt: the words are the answer', async () => {
    running.add('s3b');
    vi.spyOn(sessionRunner, 'hasPendingPermission').mockImplementation((sid: string) => sid === 's3b');
    const row = await hold('s3b', 'no, do this instead');
    expect(row.status).toBe('pending');
    expect(sends.map((s) => s.sessionId)).toEqual(['s3b']);
  });

  it('an interrupting send is never held, whatever else it asks', async () => {
    running.add('s3');
    const row = await hold('s3', 'steer', { interrupt: true });
    expect(row.status).toBe('pending');
    expect(sends).toEqual([{ sessionId: 's3', interrupt: true, source: 'mobile' }]);
  });

  it('without the flag a mid-turn send is untouched (it joins the live turn as before)', async () => {
    running.add('s4');
    const row = await sendMessageToSession('s4', 'plain', { source: 'mobile' });
    expect(row.status).toBe('pending');
    expect(sends.length).toBe(1);
  });

  it('the queue a person reads shows it as a pending row, flagged', async () => {
    await createSessionRecord('s5', 'task-5', 'proj', '/tmp', { initialProcessStatus: 'running' });
    running.add('s5');
    const row = await hold('s5', 'for later');
    const { messages } = await getSessionQueuePayload('s5');
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({ id: row.id, status: 'pending', afterTurn: true });
    expect(messages[0]).not.toHaveProperty('parkedReason');
    // The stored row is untouched: only the reading is presented.
    expect((await getQueue('s5'))[0].status).toBe('parked');
  });

  it('presents every other row as it is', () => {
    const plain = { id: 'a', status: 'pending' as const, message: 'x' };
    expect(presentAfterTurn(plain)).toBe(plain);
    const stopped = { id: 'b', status: 'parked' as const, parkedReason: STOP_PARKED_REASON, message: 'x' };
    expect(presentAfterTurn(stopped)).toBe(stopped);
  });

  it('can be edited and withdrawn while it waits', async () => {
    running.add('s6');
    const row = await hold('s6', 'old words');
    expect(await editMessage('s6', row.id, 'new words')).toBe(true);
    expect((await getQueue('s6'))[0].message).toContain('new words');
    expect(await deleteMessage('s6', row.id)).toBe(true);
    expect(await getQueue('s6')).toEqual([]);
  });

  it('a retry of the same id after it went out does not hold it again', async () => {
    running.add('s7');
    const first = await hold('s7', 'again', { messageId: 'qm-mobile-same00001' });
    running.delete('s7');
    expect(await releaseAfterTurn('s7', { viaEvent: true })).toBe('released');
    sends = [];
    running.add('s7');
    const repeat = await hold('s7', 'again', { messageId: 'qm-mobile-same00001' });
    expect(repeat.id).toBe(first.id);
    expect(repeat.status).toBe('pending');
    expect(sends.length).toBe(1);
  });
});

describe('release when the turn ends', () => {
  it('does nothing while the turn still runs', async () => {
    running.add('r1');
    await hold('r1', 'wait');
    expect(await releaseAfterTurn('r1', { viaEvent: true })).toBe('running');
    expect((await getQueue('r1'))[0].status).toBe('parked');
  });

  it('sends the oldest held row only: the next one waits for the next turn end', async () => {
    running.add('r2');
    const a = await hold('r2', 'first');
    const b = await hold('r2', 'second');
    running.delete('r2');
    expect(await releaseAfterTurn('r2', { viaEvent: true })).toBe('released');
    const rows = await getQueue('r2');
    expect(rows.find((r) => r.id === a.id)?.status).toBe('pending');
    expect(rows.find((r) => r.id === b.id)?.status).toBe('parked');
    expect(sends.map((s) => s.sessionId)).toEqual(['r2']);
    expect(sends[0].source).toBe('mobile');
    // The first row is on its way: the second does not follow it into the same turn.
    expect(await releaseAfterTurn('r2', { viaEvent: true })).toBe('busy');
    // It was delivered and its turn ended: now the second goes.
    await deleteMessage('r2', a.id);
    expect(await releaseAfterTurn('r2', { viaEvent: true })).toBe('released');
    expect((await getQueue('r2'))[0].status).toBe('pending');
  });

  it('keeps waiting behind an Interrupt & send that is already on its way in', async () => {
    running.add('r3');
    await hold('r3', 'for later');
    await enqueueMessage('r3', 'steer now');
    running.delete('r3');
    expect(await releaseAfterTurn('r3', { viaEvent: true })).toBe('busy');
  });

  it('a sweep never sends a second row right after the first', async () => {
    running.add('r4');
    const a = await hold('r4', 'one');
    await hold('r4', 'two');
    running.delete('r4');
    expect(await releaseAfterTurn('r4', { viaEvent: false })).toBe('released');
    await deleteMessage('r4', a.id);
    expect(await releaseAfterTurn('r4', { viaEvent: false })).toBe('busy');
    expect(await releaseAfterTurn('r4', { viaEvent: true })).toBe('released');
  });

  it('a Stop set the row aside: it stays unsent, shown as set aside', async () => {
    await createSessionRecord('r5', 'task-r5', 'proj', '/tmp', { initialProcessStatus: 'running' });
    running.add('r5');
    await hold('r5', 'after the job');
    expect(await setAsideAfterTurnHolds('r5')).toBe(1);
    const [row] = await getQueue('r5');
    expect(row.status).toBe('parked');
    expect(row.parkedReason).toBe(STOP_PARKED_REASON);
    await endTurn('r5');
    expect(await releaseAfterTurn('r5', { viaEvent: true })).toBe('none');
    expect(sends).toEqual([]);
  });

  it('a stop that came after the hold wins even if nobody set the row aside', async () => {
    await createSessionRecord('r6', 'task-r6', 'proj', '/tmp', { initialProcessStatus: 'running' });
    running.add('r6');
    await hold('r6', 'before the stop');
    await updateSessionRecord('r6', { stopRequest: { id: 'stop-1', requestedAt: new Date().toISOString(), state: 'confirmed' } });
    await endTurn('r6');
    expect(await releaseAfterTurn('r6', { viaEvent: true })).toBe('stopped');
    const [row] = await getQueue('r6');
    expect(row.parkedReason).toBe(STOP_PARKED_REASON);
    expect(sends).toEqual([]);
  });

  it('waits while a stop is still awaiting the host', async () => {
    await createSessionRecord('r7', 'task-r7', 'proj', '/tmp', { initialProcessStatus: 'running' });
    running.add('r7');
    await hold('r7', 'during a stop');
    await updateSessionRecord('r7', { stopRequest: { id: 'stop-2', requestedAt: new Date().toISOString(), state: 'pending' } });
    await endTurn('r7');
    expect(await releaseAfterTurn('r7', { viaEvent: true })).toBe('stopping');
    expect(sends).toEqual([]);
  });

  it('a session with no holds answers none', async () => {
    expect(await releaseAfterTurn('nobody', { viaEvent: true })).toBe('none');
  });
});

describe('a released row goes out as whoever sent it', () => {
  // 2026-12-25: the release sent every row not the person's as `api-agent`, a task's send, which
  // reopens a finished task (phase.ts REOPENING_SEND_SOURCES). A row a test run or a browser under
  // automation lined up went out that way after its request had ended. The row now keeps which
  // stand-in sent it (QueuedMessage.standIn), and the release reads it (send-sent-by.ts releasedRowSource).
  const standIns: Array<[string, string, <T>(fn: () => T) => T]> = [
    ['a test run', 'test-run', (fn) => withTestRun('garden-check', fn)],
    ['a browser under automation (webdriver)', 'browser-automation', (fn) => withAutomatedClient('webdriver', fn)],
    ['a browser under automation (headless)', 'browser-automation', (fn) => withAutomatedClient('headless', fn)],
  ];
  for (const [i, [name, source, run]] of standIns.entries()) {
    it(`${name}: its held row is released as its own source, which reopens no finished task`, async () => {
      const sid = `w-stand-in-${i}`;
      running.add(sid);
      // The phone's send route, reached by the stand-in: its request is over once this returns.
      const row = await run(() => hold(sid, 'Is the page up?'));
      expect(row).toMatchObject({ status: 'parked', parkedReason: AFTER_TURN_REASON, sentBy: 'agent', standIn: source });
      expect((await getQueue(sid))[0]).toMatchObject({ id: row.id, standIn: source });
      running.delete(sid);
      expect(await releaseAfterTurn(sid, { viaEvent: true })).toBe('released');
      expect(sends).toEqual([{ sessionId: sid, source }]);
      expect(sendSourceReopensTerminal(source)).toBe(false);
    });
  }

  it('a task\'s row sent through the API still goes as a task\'s, inside a test run\'s request too', async () => {
    running.add('w-task');
    const plain = await hold('w-task', 'Next step, please', { source: 'api-agent' });
    // A session of a test task names itself, so its route sends as `api-agent`: the row is a task's.
    const inRun = await withTestRun('garden-check', () => hold('w-task', 'And this one', { source: 'api-agent' }));
    for (const row of [plain, inRun]) {
      expect(row).toMatchObject({ status: 'parked', sentBy: 'agent' });
      expect(row).not.toHaveProperty('standIn');
    }
    running.delete('w-task');
    expect(await releaseAfterTurn('w-task', { viaEvent: true })).toBe('released');
    // The first went in and its turn ended: the one sent inside the test run's request follows.
    await deleteMessage('w-task', plain.id);
    expect(await releaseAfterTurn('w-task', { viaEvent: true })).toBe('released');
    expect(sends).toEqual([{ sessionId: 'w-task', source: 'api-agent' }, { sessionId: 'w-task', source: 'api-agent' }]);
    expect(sendSourceReopensTerminal('api-agent')).toBe(true);
  });

  // 2026-12-26: every held row that was not the person's was released as `api-agent`, so a notice of
  // Walnut's own that waited for the turn's end put a finished task back to work, and one sent at
  // once did not. A hold changes nothing about a send: each source reads the same held or not.
  it.each(['walnut-notify', 'thread-recheck', 'card-check', 'organize-stale', 'thread-snooze-wake', 'routine-trigger', 'hook:turn-end', 'peer', 'api-agent'])(
    'a row sent as %s is released as that, and reopens a finished task only where its send would', async (source) => {
      const sid = `w-own-${source}`;
      running.add(sid);
      const row = await hold(sid, 'Two answers wait on this page.', { source });
      expect(row).toMatchObject({ status: 'parked', parkedReason: AFTER_TURN_REASON, sentBy: 'agent' });
      running.delete(sid);
      expect(await releaseAfterTurn(sid, { viaEvent: true })).toBe('released');
      expect(sends).toEqual([{ sessionId: sid, source }]);
      expect(sendSourceReopensTerminal(sends[0]!.source)).toBe(source === 'peer' || source === 'api-agent');
    });

  it('a held reply still ends the wait of the task that asked: its release says so, as its send did', async () => {
    running.add('w-reply-wait');
    await hold('w-reply-wait', 'The answer you asked for.', { source: 'walnut-notify', endsWait: true });
    running.delete('w-reply-wait');
    expect(await releaseAfterTurn('w-reply-wait', { viaEvent: true })).toBe('released');
    expect(sends).toEqual([{ sessionId: 'w-reply-wait', source: 'walnut-notify', endsWait: true }]);
  });

  it('a notice someone rewrote carries their words: it is released as a task\'s row', async () => {
    running.add('w-reworded');
    const row = await hold('w-reworded', 'Two answers wait.', { source: 'walnut-notify' });
    expect(await editMessage('w-reworded', row.id, 'Please redo the second page')).toBe(true);
    running.delete('w-reworded');
    expect(await releaseAfterTurn('w-reworded', { viaEvent: true })).toBe('released');
    expect(sends.map((s) => s.source)).toEqual(['api-agent']);
  });

  it('the person\'s own row still goes as the phone\'s send, and names no stand-in', async () => {
    running.add('w-his');
    const row = await hold('w-his', 'then ship it');
    expect(row).toMatchObject({ sentBy: 'person' });
    expect(row).not.toHaveProperty('standIn');
    expect(row).not.toHaveProperty('sentAs');
    // Byte for byte the row an older version wrote: no new key on disk.
    expect(JSON.parse(await fsp.readFile(SESSION_QUEUE_FILE, 'utf8')).queues['w-his'][0]).not.toHaveProperty('standIn');
    running.delete('w-his');
    expect(await releaseAfterTurn('w-his', { viaEvent: true })).toBe('released');
    expect(sends).toEqual([{ sessionId: 'w-his', source: 'mobile' }]);
  });

  it('a send that names the stand-in whose words it carries is released as that stand-in\'s (a reply on a thread, sent after its request ended)', async () => {
    // org/thread-reply.ts sends a reply from its wake, as an agent's: the stand-in that wrote it
    // rides in `standIn`, since no request's scope is open any more. A name that is no stand-in's is not kept.
    const cases: Array<[string, string | undefined, string]> = [
      ['w-reply-run', 'test-run', 'test-run'], ['w-reply-window', 'browser-automation', 'browser-automation'],
      ['w-reply-task', undefined, 'agent'], ['w-reply-other', 'mobile', 'agent'],
    ];
    for (const [sid, standIn, source] of cases) {
      running.add(sid);
      const row = await hold(sid, 'A reply written on a thread', { source: 'agent', ...(standIn ? { standIn } : {}) });
      expect(row, sid).toMatchObject({ status: 'parked', parkedReason: AFTER_TURN_REASON });
      expect((row as { standIn?: string }).standIn, sid).toBe(source === 'agent' ? undefined : source);
      running.delete(sid);
      expect(await releaseAfterTurn(sid, { viaEvent: true }), sid).toBe('released');
    }
    expect(sends).toEqual(cases.map(([sessionId, , source]) => ({ sessionId, source })));
  });

  it('a stand-in\'s held row edited by anyone else carries their words: the stand-in\'s mark goes, and it is released as a task\'s row', async () => {
    running.add('w-taken');
    const row = await withTestRun('garden-check', () => hold('w-taken', 'Is the page up?'));
    expect(row).toMatchObject({ sentBy: 'agent', standIn: 'test-run' });
    // The user or a task's session rewrites it (queued-change.ts editQueued: an agent's row is anyone's to edit).
    expect(await editMessage('w-taken', row.id, 'Ship it once the tests pass')).toBe(true);
    const after = (await getQueue('w-taken'))[0];
    expect(after).toMatchObject({ id: row.id, sentBy: 'agent' });
    expect(after).not.toHaveProperty('standIn');
    expect(after.message).toContain('Ship it once the tests pass');
    running.delete('w-taken');
    expect(await releaseAfterTurn('w-taken', { viaEvent: true })).toBe('released');
    // No longer a test run's send, which opens no finished task: their words go as a task's row does.
    expect(sends).toEqual([{ sessionId: 'w-taken', source: 'api-agent' }]);
  });

  it('a row held for a cold session\'s next wake goes out under the source its send had: a stand-in\'s edit makes that the stand-in\'s, anyone else\'s edit after it a task\'s again', async () => {
    // Another task's note waits for the session's next wake as `peer` (cold-hold.ts coldSend.source), a
    // source that opens a finished task again: the words a check typed over it must not go out under it.
    const typedOver = await enqueueMessage('w-cold', 'A note from another task', { heldReason: COLD_HOLD_REASON, coldSend: { source: 'peer' }, sentBy: 'agent' });
    expect(await withTestRun('garden-check', () => editMessage('w-cold', typedOver.id, 'words a check typed over it'))).toBe(true);
    expect((await getQueue('w-cold'))[0]).toMatchObject({ sentBy: 'agent', standIn: 'test-run', coldSend: { source: 'test-run' } });
    expect(await releaseAndSend('w-cold', 'its test')).toBe(1);

    const takenBack = await enqueueMessage('w-cold-again', 'A note from another task', { heldReason: COLD_HOLD_REASON, coldSend: { source: 'peer', endsWait: true }, sentBy: 'agent' });
    expect(await withAutomatedClient('webdriver', () => editMessage('w-cold-again', takenBack.id, 'words a window typed over it'))).toBe(true);
    expect(await editMessage('w-cold-again', takenBack.id, 'Go on with the next step')).toBe(true);
    const row = (await getQueue('w-cold-again'))[0];
    expect(row).toMatchObject({ sentBy: 'agent', coldSend: { source: 'api-agent', endsWait: true } });
    expect(row).not.toHaveProperty('standIn');
    expect(await releaseAndSend('w-cold-again', 'its test')).toBe(1);

    // A held row no stand-in touched keeps its own source through an edit.
    const plain = await enqueueMessage('w-cold-plain', 'A note from another task', { heldReason: COLD_HOLD_REASON, coldSend: { source: 'peer' }, sentBy: 'agent' });
    expect(await editMessage('w-cold-plain', plain.id, 'A note, reworded')).toBe(true);
    expect((await getQueue('w-cold-plain'))[0].coldSend).toEqual({ source: 'peer' });

    expect(sends).toEqual([{ sessionId: 'w-cold', source: 'test-run', endsWait: true }, { sessionId: 'w-cold-again', source: 'api-agent', endsWait: true }]);
    expect([sendSourceReopensTerminal('peer'), sendSourceReopensTerminal('test-run')]).toEqual([true, false]);
  });

  it('his held row edited by a stand-in carries the stand-in\'s words: released as the stand-in\'s, never as his', async () => {
    running.add('w-edit');
    const row = await hold('w-edit', 'his own words');
    // Called here below the route: the normal entry refuses a stand-in's edit of his row first
    // (sessions/queued-change.ts editQueued, person-row-guard.ts keptFor). This is what holds if a
    // caller ever reaches the queue's own edit.
    expect(await withTestRun('garden-check', () => editMessage('w-edit', row.id, 'words a check typed over them'))).toBe(true);
    expect((await getQueue('w-edit'))[0]).toMatchObject({ id: row.id, sentBy: 'agent', standIn: 'test-run' });
    running.delete('w-edit');
    expect(await releaseAfterTurn('w-edit', { viaEvent: true })).toBe('released');
    expect(sends).toEqual([{ sessionId: 'w-edit', source: 'test-run' }]);
  });

  it('a row an older version held for a stand-in names none: it goes as before', async () => {
    running.add('w-old');
    await enqueueMessage('w-old', 'framed by an older version', { heldReason: AFTER_TURN_REASON, sentBy: 'agent' });
    running.delete('w-old');
    expect(await releaseAfterTurn('w-old', { viaEvent: true })).toBe('released');
    expect(sends.map((s) => s.source)).toEqual(['api-agent']);
  });
});

describe('the turn-end events and the boot sweep', () => {
  it('a session:result releases the row once the runner lets go of the turn', async () => {
    await startQueueAfterTurn();
    running.add('e1');
    const row = await hold('e1', 'after the result');
    running.delete('e1');
    bus.emit(EventNames.SESSION_RESULT, { sessionId: 'e1', result: 'done' }, ['*'], { source: 'test' });
    await waitFor('the row to be released', async () => (await getQueue('e1'))[0]?.status === 'pending');
    expect((await getQueue('e1'))[0].id).toBe(row.id);
  });

  it('the session going idle (a status change) releases the row', async () => {
    await startQueueAfterTurn();
    await createSessionRecord('e3', 'task-e3', 'proj', '/tmp', { initialProcessStatus: 'running' });
    await startTurn('e3');
    const row = await hold('e3', 'after the status change');
    await endTurn('e3');
    bus.emit(EventNames.SESSION_STATUS_CHANGED, { sessionId: 'e3', process_status: 'idle' }, ['*'], { source: 'test' });
    await waitFor('the row to be released', async () => (await getQueue('e3')).find((r) => r.id === row.id)?.status === 'pending');
  });

  it('an event that comes a tick before the runner lets go is retried', async () => {
    await startQueueAfterTurn();
    running.add('e2');
    await hold('e2', 'late runner');
    bus.emit(EventNames.SESSION_RESULT, { sessionId: 'e2', result: 'done' }, ['*'], { source: 'test' });
    setTimeout(() => running.delete('e2'), 700);
    await waitFor('the row to be released', async () => (await getQueue('e2'))[0]?.status === 'pending', 8000);
  });

  it('a hold a restart left behind goes out at boot (its turn is gone)', async () => {
    running.add('b1');
    const row = await hold('b1', 'left behind');
    running.clear();
    resetCache();
    await startQueueAfterTurn();
    await waitFor('the leftover to be released', async () => (await getQueue('b1')).find((r) => r.id === row.id)?.status === 'pending', 8000);
  });
});
