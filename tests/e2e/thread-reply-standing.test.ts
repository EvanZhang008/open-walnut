/**
 * A summary the node wrote after his last message is its reply, on a real server
 * (src/core/org/thread-reply-standing.ts; 2026-11-30: a working thread whose node answered his
 * follow-ups only by rewriting its summary, in turns he did not start, was reminded every 30 minutes
 * as "his last message has no reply", and thread_get counted every message as unanswered).
 * Since 2026-12-26 the count is the card's own status (thread-status5.ts unansweredOf): on a thread at work such a summary
 * tells how it goes, and he waits until the node says it is answered.
 * His follow-ups go through the store as the Follow up box files them; the node's answer is its
 * own thread_update op through the server's routes; the reminder pass runs by hand at a chosen time.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import fs from 'node:fs/promises';
import type { Server } from 'node:http';
import { createMockConstants } from '../helpers/mock-constants.js';
vi.mock('../../src/constants.js', () => createMockConstants('thread-reply-standing-e2e', { IS_EPHEMERAL: true }));
import { WALNUT_HOME } from '../../src/constants.js';
import { startServer, stopServer } from '../../src/web/server.js';
import { addTask, updateTaskRaw } from '../../src/core/task-manager.js';
import { createSessionRecord } from '../../src/core/session-tracker.js';
import { settleUserStatusSync, stopUserStatusSync } from '../../src/core/user-status-sync.js';
import { executeOp } from '../../src/ops/index.js';
import { fileThreadMessage, mergeThread, readThreads } from '../../src/core/org/threads-store.js';
import { hisLastUnanswered } from '../../src/core/org/thread-reply-standing.js';
import { recordTold } from '../helpers/session-told.js';
import { _resetOrgEnabledForTesting } from '../../src/core/org/org-enabled.js';
import { runThreadRecheck, THREAD_RECHECK_SOURCE } from '../../src/core/org/thread-recheck.js';

let server: Server;
let root: string;
interface Lead { id: string; sid: string }
let n = 0;
async function newLead(): Promise<Lead> {
  const lead = (await addTask({ title: `Garden VP ${++n}`, project: `GardenProj${n}`, source: 'local', org_role: 'lead' } as never)).task;
  const sid = `trs-lead-${n}`;
  await createSessionRecord(sid, lead.id, `GardenProj${n}`);
  return { id: lead.id, sid };
}
const run = async (lead: Lead, name: string, args: Record<string, unknown>) => {
  const out = await executeOp(name, args, { apiBase: root, origin: '__local__', callerMode: 'session', callerSid: lead.sid });
  if (!out.ok) throw new Error(out.message);
  return out.result as Record<string, any>;
};
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
// What each lead's session was told, taken by a CLI or not (tests/helpers/session-told.ts).
const toldLog = recordTold();
const notes = async (lead: Lead) => (await toldLog.rowsTo(lead.sid)).filter((m) => m.source === THREAD_RECHECK_SOURCE || m.message.includes('Walnut: threads'));
async function shownOnRoute(lead: Lead, id: string): Promise<boolean | undefined> {
  const body = await (await fetch(`${root}/api/v1/tasks/${lead.id}/threads?open=1`)).json() as { threads: Array<{ id: string; shown: boolean }> };
  return body.threads.find((t) => t.id === id)?.shown;
}

beforeAll(async () => {
  _resetOrgEnabledForTesting(true);
  server = await startServer({ port: 0, dev: true });
  // The status written by hand below must outlive the server's own sweep.
  await settleUserStatusSync();
  stopUserStatusSync();
  root = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
afterAll(async () => { toldLog.stop(); _resetOrgEnabledForTesting(); await stopServer(); await fs.rm(WALNUT_HOME, { recursive: true, force: true }); });

describe('his follow-ups with only the node\'s summary after them', () => {
  it('no reminder says he has no reply, and the thread stays out of his sight; once the node calls it answered thread_get counts none unanswered', async () => {
    const lead = await newLead();
    const id = (await fileThreadMessage(lead.id, { text: 'when do the tomato seedlings go out?', via: 'chat', at: ago(300) })).thread.id;
    for (const [i, min] of [[1, 280], [2, 260], [3, 250], [4, 240]] as const) {
      await fileThreadMessage(lead.id, { text: `and the basil, question ${i}?`, via: 'follow-up', threadId: id, at: ago(min) });
    }
    // Before the node writes: his last message has no reply, and thread_get says so.
    const before = await run(lead, 'thread_get', { id });
    expect(before.outcome).toContain('5 message(s), 5 with no answer yet');

    // The node writes in a turn he did not start: only how the work goes, and it says so (needs: nothing; without it, words on a
    // thread at work are his to read and answer him, 2026-12-27).
    await run(lead, 'thread_update', { id, state: 'working', needs: 'nothing', reply: 'Looking up the frost dates for the seedlings and the basil.' });
    const t = (await readThreads(lead.id)).threads.find((x) => x.id === id)!;
    expect(t.messages.every((m) => !m.answer)).toBe(true);
    expect(t).toMatchObject({ state: 'working', replyAt: expect.any(String) });

    const after = await run(lead, 'thread_get', { id });
    expect(after.outcome).toContain('5 message(s), 5 with no answer yet');

    // Its session is between turns: a task with no status counts as at work.
    await updateTaskRaw(lead.id, { user_status: { state: 'waiting', at: new Date().toISOString(), lines: [] } } as never);
    // Past the reply clock: it wrote to him, so no note says he has no reply. He waits for the answers, told once, however long it stays so.
    for (const min of [31, 90, 24 * 60]) await runThreadRecheck(Date.parse(t.replyAt!) + min * 60_000);
    const told = await notes(lead);
    expect(told).toHaveLength(1);
    expect(told[0].message).toContain('only your holding words');
    expect(told[0].message).not.toContain('has no reply');
    expect(await shownOnRoute(lead, id)).toBe(false);

    await run(lead, 'thread_update', { id, state: 'answered', reply: 'The seedlings are out since today; the basil waits a week more.' });
    expect((await run(lead, 'thread_get', { id })).outcome).toContain('5 message(s).');
    expect(await shownOnRoute(lead, id)).toBe(true);
  });

  it('a follow-up with no summary after it is still reminded as unanswered, aged from his message', async () => {
    const lead = await newLead();
    const id = (await fileThreadMessage(lead.id, { text: 'is the greenhouse vent fixed?', via: 'chat', at: ago(300) })).thread.id;
    await run(lead, 'thread_update', { id, state: 'working', reply: 'The vent motor is ordered.' });
    await fileThreadMessage(lead.id, { text: 'which motor did you pick?', via: 'follow-up', threadId: id, at: new Date().toISOString() });
    // A write of the node's that leaves the summary alone does not answer him.
    await run(lead, 'thread_update', { id, title: 'Greenhouse vent motor' });
    const t = (await readThreads(lead.id)).threads.find((x) => x.id === id)!;
    const his = Date.parse(t.messages[t.messages.length - 1].at);
    expect(await runThreadRecheck(his + 4 * 3600_000)).toContain(lead.id);
    const note = (await notes(lead))[0].message.split('<system-reminder>')[0];
    expect(note).toContain('his last message (4 hours ago) has no reply on this thread');
    expect((await run(lead, 'thread_get', { id })).outcome).toContain('with no answer yet');
  });

  it('a message of his merged under a summary written before it came is still unanswered: reminded, counted, aged from his message', async () => {
    const lead = await newLead();
    // His message on a second thread, written before the node's summary on the first.
    const into = (await fileThreadMessage(lead.id, { text: 'open the greenhouse vents at noon', via: 'chat', at: ago(240) })).thread.id;
    const from = (await fileThreadMessage(lead.id, { text: 'the vent motor squeaks, oil it', via: 'chat', at: ago(120), newThreadId: 'th-0e2e0bbbb002' })).thread.id;
    expect(from).not.toBe(into);
    await run(lead, 'thread_update', { id: into, state: 'working', reply: 'The vents open at noon from tomorrow.' });
    // The store merges it under that thread later (a merge no reply of the turn carries).
    await mergeThread(lead.id, from, into, `task:${lead.id}`);
    const t = (await readThreads(lead.id)).threads.find((x) => x.id === into)!;
    const moved = t.messages.find((m) => m.text.startsWith('the vent motor'))!;
    expect(moved.at < t.replyAt!).toBe(true);
    expect(moved.arrivedAt).toBe(t.updatedAt);
    expect(hisLastUnanswered(t)).toBe(true);
    expect((await run(lead, 'thread_get', { id: into })).outcome).toContain('2 message(s), 1 with no answer yet');
    expect(await runThreadRecheck(Date.parse(t.updatedAt) + 31 * 60_000)).toContain(lead.id);
    const note = (await notes(lead))[0].message.split('<system-reminder>')[0];
    // His message was written about two and a half hours before this pass, not when the merge wrote the thread.
    expect(note).toContain('his last message (3 hours ago) has no reply on this thread');
  });
});

