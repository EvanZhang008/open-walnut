/**
 * A thread's owner is told when the work the thread is with ended, on a real server (experiment
 * threads_work_ended_tell; src/core/org/thread-work-ended.ts, the note of thread-recheck.ts).
 *
 * A lead with a session keeps a thread that names a child task and sets it aside as handed on. The
 * child completes. With the switch off a pass of the thread reminder sends nothing (a pending
 * thread is never overdue). With it on, the pass six minutes after the end puts ONE notice of its
 * own in the lead's session (never a line of the overdue note) naming that thread and the task,
 * recorded on the thread without moving its clock;
 * a second pass sends nothing; and once the lead writes the thread, nothing is due. While the lead
 * is in a turn the line waits, unmarked, and goes on the first pass that finds it between turns (an
 * overdue thread's line still goes meanwhile); a thread with a message of his left unanswered is told
 * of the end as owed (his answer first, no close), and later by the reply clock's own line; one the
 * reply clock names in the same pass is still told of the end, in its own notice. A pass that sends
 * that notice sends the lead nothing else: its overdue note goes on the next pass.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import fs from 'node:fs/promises';
import type { Server } from 'node:http';
import { createMockConstants } from '../helpers/mock-constants.js';
vi.mock('../../src/constants.js', () => createMockConstants('thread-work-ended-e2e', { IS_EPHEMERAL: true }));
import { WALNUT_HOME } from '../../src/constants.js';
import { startServer, stopServer } from '../../src/web/server.js';
import { addTask, completeTask, getTask } from '../../src/core/task-manager.js';
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js';
import { executeOp } from '../../src/ops/index.js';
import { fileThreadMessage, readThreads, setThreadAnswers } from '../../src/core/org/threads-store.js';
import { recordTold } from '../helpers/session-told.js';
import { _resetOrgEnabledForTesting } from '../../src/core/org/org-enabled.js';
import { runThreadRecheck, THREAD_RECHECK_SOURCE } from '../../src/core/org/thread-recheck.js';

let server: Server;
let root: string;
interface Lead { id: string; sid: string; project: string }
let n = 0;
async function newLead(): Promise<Lead> {
  const project = `OrchardProj${++n}`;
  const lead = (await addTask({ title: `VP Orchard ${n}`, project, source: 'local', org_role: 'lead' } as never)).task;
  const sid = `twe-lead-${n}`;
  await createSessionRecord(sid, lead.id, project);
  // A new record reads as running; the lead is between turns unless a case says otherwise.
  await inTurn({ id: lead.id, sid, project }, false);
  return { id: lead.id, sid, project };
}
/** The lead's session is in a turn, or between turns with its CLI alive. */
async function inTurn(lead: Lead, running: boolean): Promise<void> {
  // A record that says running with no process behind it is repaired whenever any session is started
  // (session-tracker.ts fixStaleRecords): an earlier case's note, delivered late, ended this turn under
  // load (2026-12-17). A record whose provider has no OS process is left as it is.
  await updateSessionRecord(lead.sid, { process_status: running ? 'running' : 'idle', provider: running ? 'sdk' : 'cli' } as never);
}
const run = async (lead: Lead, name: string, args: Record<string, unknown>) => {
  const out = await executeOp(name, args, { apiBase: root, origin: '__local__', callerMode: 'session', callerSid: lead.sid });
  if (!out.ok) throw new Error(out.message);
  return out.result as Record<string, any>;
};
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
// The same reader as the overdue note's e2e (thread-recheck.test.ts): by its source, or by the envelope's sender.
// What each lead's session was told, taken by a CLI or not (tests/helpers/session-told.ts).
const toldLog = recordTold();
const notes = async (lead: Lead) => (await toldLog.rowsTo(lead.sid)).filter((m) => m.source === THREAD_RECHECK_SOURCE || m.message.includes('Walnut: threads'));
const flag = async (on: boolean) => {
  const res = await fetch(`${root}/api/config`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ experimental: { threads_work_ended_tell: on } }) });
  expect(res.status).toBe(200);
};
const MIN = 60_000;

/**
 * A lead's thread: his request, the lead's answer in the chat that a task has it, the thread handed
 * to that child task and set aside; then the child completed. `unanswered`: the lead never answered
 * his message and only called the thread working.
 */
async function handedAndDone(title: string, opts: { lead?: Lead; unanswered?: boolean } = {}): Promise<{ lead: Lead; thread: string; child: string; endedAt: number }> {
  const lead = opts.lead ?? await newLead();
  const filed = (await fileThreadMessage(lead.id, { text: `please ${title.toLowerCase()}`, via: 'chat', at: ago(120) })).thread;
  const thread = filed.id;
  const child = (await addTask({ title, project: lead.project, source: 'local', parent_task_id: lead.id } as never)).task;
  // The plain shape: the lead answered his message before it handed the work on (an unanswered one is told as owed).
  if (!opts.unanswered) await setThreadAnswers(lead.id, new Map([[filed.messages[0].id, { text: `A task of its own does it: ${title}.`, at: new Date().toISOString() }]]));
  await run(lead, 'thread_update', { id: thread, state: opts.unanswered ? 'working' : 'pending', title, add_tasks: [child.id] });
  // The end is after the thread's last write, as when a child finishes hours later.
  await new Promise((r) => setTimeout(r, 25));
  await completeTask(child.id);
  const done = await getTask(child.id);
  expect(done.phase).toBe('COMPLETE');
  return { lead, thread, child: child.id, endedAt: Date.parse(done.phase_changed_at ?? done.completed_at ?? '') };
}

beforeAll(async () => {
  _resetOrgEnabledForTesting(true);
  server = await startServer({ port: 0, dev: true });
  root = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
afterAll(async () => { toldLog.stop(); _resetOrgEnabledForTesting(); await stopServer(); await fs.rm(WALNUT_HOME, { recursive: true, force: true }); });

describe('a thread whose child task completed', () => {
  it('with the switch off nothing is sent and nothing is marked', async () => {
    await flag(false);
    const { lead, thread, endedAt } = await handedAndDone('Mulch the raspberry rows');
    expect(Number.isFinite(endedAt)).toBe(true);
    expect(await runThreadRecheck(endedAt + 6 * MIN)).not.toContain(lead.id);
    // The look before the switch goes on (thread-note-count.ts): counted as if it were on, this
    // lead's one thread is the line its note would carry; counted as it is, nothing is due.
    const { countThreadNotes } = await import('../../src/core/org/thread-note-count.js');
    const counted = await countThreadNotes(endedAt + 6 * MIN, { every: true });
    expect(counted.reasons).toContain('ended');
    expect(counted.nodes.find((n) => n.node === lead.id)).toEqual({ node: lead.id, overdue: 0, due: { ended: 1 }, named: { overdue: 0, lines: 0, alone: 1 }, held: 0, leftOver: 0, target: 'between_turns', wakes: true, unsettled: false });
    expect(counted.totals.due.ended).toBeGreaterThanOrEqual(1);
    expect(JSON.stringify(counted)).not.toContain('raspberry');
    expect((await countThreadNotes(endedAt + 6 * MIN)).nodes.find((n) => n.node === lead.id)).toBeUndefined();
    // The same count over the route, as a walk on a copy of a home asks it: ids and counts, and the totals alone.
    const when = encodeURIComponent(new Date(endedAt + 6 * MIN).toISOString());
    const asked = await fetch(`${root}/api/v1/thread-note-count?every=1&at=${when}`);
    expect(asked.status).toBe(200);
    const body = await asked.json() as { reasons: string[]; nodes: Array<{ node: string; wakes: boolean }>; totals: { due: { ended?: number } } };
    expect(body.reasons).toContain('ended');
    expect(body.nodes.find((n) => n.node === lead.id)).toMatchObject({ due: { ended: 1 }, wakes: true });
    expect(JSON.stringify(body)).not.toContain('raspberry');
    const totals = await (await fetch(`${root}/api/v1/thread-note-count?every=1&totals=1&at=${when}`)).json() as Record<string, unknown>;
    expect(Object.keys(totals).sort()).toEqual(['at', 'reasons', 'totals']);
    expect((await fetch(`${root}/api/v1/thread-note-count?at=soon`)).status).toBe(400);
    (await import('../../src/web/routes/thread-note-count-v1.js')).forgetNoteCount();
    // In a turn its line would wait: no note for it on this pass.
    await inTurn(lead, true);
    expect((await countThreadNotes(endedAt + 6 * MIN, { every: true })).nodes.find((n) => n.node === lead.id)).toMatchObject({ due: { ended: 1 }, named: { overdue: 0, lines: 0, alone: 0 }, held: 1, target: 'in_turn', wakes: false });
    await inTurn(lead, false);
    // Counting sends nothing and marks nothing.
    expect(await notes(lead)).toHaveLength(0);
    expect((await readThreads(lead.id)).threads.find((t) => t.id === thread)!.endedTold).toBeUndefined();
  });

  it('with the switch on its lead gets one note naming the thread, once', async () => {
    await flag(true);
    const { lead, thread, child, endedAt } = await handedAndDone('Build the bean trellis');
    const before = (await readThreads(lead.id)).threads.find((t) => t.id === thread)!;
    expect(before.tasks).toContain(child);
    expect(endedAt).toBeGreaterThan(Date.parse(before.updatedAt));

    // Inside the grace: the turn the completion starts usually writes the thread first.
    expect(await runThreadRecheck(endedAt + 2 * MIN)).not.toContain(lead.id);
    expect(await notes(lead)).toHaveLength(0);

    // What the count says of this pass is what the pass then does: the same nodes woken, the same lines.
    const { countThreadNotes } = await import('../../src/core/org/thread-note-count.js');
    const counted = await countThreadNotes(endedAt + 6 * MIN);
    expect(counted.reasons).toEqual(['ended']);
    expect(await notes(lead)).toHaveLength(0);
    const woken = await runThreadRecheck(endedAt + 6 * MIN);
    expect(woken).toContain(lead.id);
    expect(counted.nodes.filter((n) => n.wakes).map((n) => n.node).sort()).toEqual([...woken].sort());
    expect(counted.nodes.find((n) => n.node === lead.id)!.named).toEqual({ overdue: 0, lines: 0, alone: 1 });
    const sent = await notes(lead);
    expect(sent).toHaveLength(1);
    const note = sent[0].message.split('<system-reminder>')[0];
    expect(note).toContain('kind="notification"');
    expect(note).toContain('outcome="thread-work-ended"');
    expect(note).toContain('note="the work of a thread ended"');
    expect(note).not.toContain('threads-overdue');
    expect(note).not.toContain('no reply for too long');
    expect(note).toContain(`- ${thread} "Build the bean trellis": task "Build the bean trellis" (${child}) completed 6 minutes ago, after this thread was last written (state pending). Its work ended: close it now`);

    // Recorded as told, confirmed, and the thread's own clock did not move.
    const marked = (await readThreads(lead.id)).threads.find((t) => t.id === thread)!;
    expect(marked.endedTold).toEqual({ end: new Date(endedAt).toISOString(), at: new Date(endedAt + 6 * MIN).toISOString() });
    expect(marked.updatedAt).toBe(before.updatedAt);
    expect(marked.state).toBe('pending');

    // The same end is told once: later passes send nothing.
    expect(await runThreadRecheck(endedAt + 11 * MIN)).not.toContain(lead.id);
    expect(await runThreadRecheck(endedAt + 3 * 60 * MIN)).not.toContain(lead.id);
    expect(await notes(lead)).toHaveLength(1);
  });

  it('a thread its lead wrote after the end is not named, and the switch turned off again stops the note', async () => {
    await flag(true);
    const written = await handedAndDone('Turn the compost heap');
    await run(written.lead, 'thread_update', { id: written.thread, state: 'answered', reply: 'The compost heap is turned and covered; nothing is left to do on it.' });
    expect(await runThreadRecheck(Date.now() + 6 * MIN)).not.toContain(written.lead.id);
    expect(await notes(written.lead)).toHaveLength(0);

    const off = await handedAndDone('Prune the pear trees');
    await flag(false);
    expect(await runThreadRecheck(off.endedAt + 6 * MIN)).not.toContain(off.lead.id);
    expect(await notes(off.lead)).toHaveLength(0);
  });

  it('while its lead is in a turn the line waits, unmarked; the first pass that finds the lead between turns sends it', async () => {
    await flag(true);
    const { lead, thread, child, endedAt } = await handedAndDone('Stake the tomato rows');
    // The turn the child's own notice started is still running: it writes its threads at its end.
    await inTurn(lead, true);
    expect(await runThreadRecheck(endedAt + 6 * MIN)).not.toContain(lead.id);
    expect(await runThreadRecheck(endedAt + 11 * MIN)).not.toContain(lead.id);
    expect(await notes(lead)).toHaveLength(0);
    const waiting = (await readThreads(lead.id)).threads.find((t) => t.id === thread)!;
    expect(waiting.endedTold).toBeUndefined();
    expect(waiting.recheck).toBeUndefined();

    await inTurn(lead, false);
    expect(await runThreadRecheck(endedAt + 16 * MIN)).toContain(lead.id);
    const sent = await notes(lead);
    expect(sent).toHaveLength(1);
    expect(sent[0].message).toContain(`- ${thread} "Stake the tomato rows": task "Stake the tomato rows" (${child}) completed 16 minutes ago, after this thread was last written (state pending). Its work ended: close it now`);
    expect((await readThreads(lead.id)).threads.find((t) => t.id === thread)!.endedTold).toEqual({ end: new Date(endedAt).toISOString(), at: new Date(endedAt + 16 * MIN).toISOString() });
  });

  it('a lead running only for its background work is in no turn: the line goes', async () => {
    await flag(true);
    const { lead, thread, endedAt } = await handedAndDone('Net the cherry trees');
    // Its foreground turn is over; a background command it left behind keeps the record "running".
    await inTurn(lead, true);
    const { sessionRunner } = await import('../../src/providers/claude-code-session.js');
    const background = vi.spyOn(sessionRunner, 'onlyBackgroundRuns').mockImplementation((sid: string) => sid === lead.sid);
    try {
      expect(await runThreadRecheck(endedAt + 6 * MIN)).toContain(lead.id);
    } finally {
      background.mockRestore();
    }
    const sent = await notes(lead);
    expect(sent).toHaveLength(1);
    expect(sent[0].message).toContain(`- ${thread} "Net the cherry trees": task `);
    expect((await readThreads(lead.id)).threads.find((t) => t.id === thread)!.endedTold).toMatchObject({ end: new Date(endedAt).toISOString() });
  });

  it('an overdue thread is still named while the lead is in a turn; only the line beside it waits for the turn to end', async () => {
    await flag(true);
    const lead = await newLead();
    const late = (await fileThreadMessage(lead.id, { text: 'did the seedlings get water?', via: 'chat', at: ago(90) })).thread.id;
    const { thread, endedAt } = await handedAndDone('Net the cherry trees', { lead });
    await inTurn(lead, true);
    expect(await runThreadRecheck(endedAt + 6 * MIN)).toContain(lead.id);
    const first = await notes(lead);
    expect(first).toHaveLength(1);
    const overdue = first[0].message.split('<system-reminder>')[0];
    expect(overdue).toContain(`- ${late} `);
    expect(overdue).toContain('has no reply on this thread');
    expect(overdue).toContain('note="threads with no reply for too long"');
    expect(overdue).not.toContain(thread);
    // The ended thread is not marked: its line is still due for the pass that finds the lead between
    // turns (the case above). The note just sent started a turn here, so that pass is not run on this lead.
    const after = (await readThreads(lead.id)).threads;
    expect(after.find((t) => t.id === thread)!.endedTold).toBeUndefined();
    expect(after.find((t) => t.id === late)!.recheck).toMatchObject({ why: 'reply' });
    expect(after.find((t) => t.id === late)!.recheck?.pending).toBeUndefined();
  });

  // One note, one turn per pass: a pass that sends the notice of ended work sends that lead nothing
  // else, and the overdue thread it does not name waits, unmarked, for the next pass.
  it('a pass that sends the notice of ended work sends nothing else; the overdue note goes on the next pass', async () => {
    await flag(true);
    const lead = await newLead();
    const late = (await fileThreadMessage(lead.id, { text: 'did the tomatoes get staked?', via: 'chat', at: ago(90) })).thread.id;
    const { thread, endedAt } = await handedAndDone('Net the plum trees', { lead });
    // The count says the same: the notice alone, the overdue thread left over for the next pass.
    const { countThreadNotes } = await import('../../src/core/org/thread-note-count.js');
    expect((await countThreadNotes(endedAt + 6 * MIN)).nodes.find((x) => x.node === lead.id)).toMatchObject({ overdue: 1, named: { overdue: 0, lines: 0, alone: 1 }, leftOver: 1, wakes: true });
    expect(await runThreadRecheck(endedAt + 6 * MIN)).toContain(lead.id);
    const first = await notes(lead);
    expect(first).toHaveLength(1);
    const notice = first[0].message.split('<system-reminder>')[0];
    expect(notice).toContain('outcome="thread-work-ended"');
    expect(notice).not.toContain(late);
    expect((await readThreads(lead.id)).threads.find((t) => t.id === late)!.recheck).toBeUndefined();
    // The next pass: the overdue note, which leaves out the thread already told of its end.
    expect(await runThreadRecheck(endedAt + 11 * MIN)).toContain(lead.id);
    const both = await notes(lead);
    expect(both).toHaveLength(2);
    const overdue = both[1].message.split('<system-reminder>')[0];
    expect(overdue).toContain('outcome="threads-overdue"');
    expect(overdue).toContain(`- ${late} `);
    expect(overdue).not.toContain(thread);
    expect((await readThreads(lead.id)).threads.find((t) => t.id === late)!.recheck).toMatchObject({ why: 'reply' });
  });

  it('a thread with a message of his left unanswered is told of the end as owed: his answer first, never a close', async () => {
    await flag(true);
    const { lead, thread, endedAt } = await handedAndDone('Dig the potato trench', { unanswered: true });
    // The lead's own write (working, the task added) restarted the reply clock, so the overdue line
    // is not due yet: the end, past its grace, is told by its own line, which asks for his answer.
    expect(await runThreadRecheck(endedAt + 6 * MIN)).toContain(lead.id);
    const first = await notes(lead);
    expect(first).toHaveLength(1);
    const owed = first[0].message.split('<system-reminder>')[0];
    expect(owed).toContain('outcome="thread-work-ended"');
    expect(owed).toContain(`- ${thread} "Dig the potato trench": task `);
    expect(owed).toContain('A message of his on it still has no answer: give him that answer now');
    expect(owed).toContain('Do not close it before he has it.');
    expect(owed).not.toContain('close it now');
    const told = (await readThreads(lead.id)).threads.find((t) => t.id === thread)!;
    expect(told.endedTold).toMatchObject({ end: new Date(endedAt).toISOString() });
    expect(told.endedTold?.pending).toBeUndefined();
    // Still unanswered when the reply clock runs out: its own line, and the end is not told again.
    expect(await runThreadRecheck(endedAt + 40 * MIN)).toContain(lead.id);
    const sent = await notes(lead);
    expect(sent).toHaveLength(2);
    const note = sent[1].message.split('<system-reminder>')[0];
    expect(note).toContain(`- ${thread} "Dig the potato trench": his last message`);
    expect(note).toContain('has no reply on this thread (state working)');
    expect(note).toContain('note="threads with no reply for too long"');
    expect(note).not.toContain('Its work ended');
    expect(note).not.toContain('completed');
    const marked = (await readThreads(lead.id)).threads.find((t) => t.id === thread)!;
    expect(marked.recheck).toMatchObject({ why: 'reply' });
    expect(marked.recheck?.pending).toBeUndefined();
  });

  // Until 2026-12-18 the end was a line of the overdue note: a thread the reply clock named there for
  // an answer it owed him kept that overdue line alone, and its end was marked told without a word.
  it('a thread the reply clock names in the same pass is still told of its end on that pass, in its own notice', async () => {
    await flag(true);
    const { lead, thread, child, endedAt } = await handedAndDone('Lime the brassica bed', { unanswered: true });
    // The first pass after the end comes when his message has also waited past the reply clock.
    expect(await runThreadRecheck(endedAt + 40 * MIN)).toContain(lead.id);
    const sent = (await notes(lead)).map((m) => m.message.split('<system-reminder>')[0]);
    const ended = sent.filter((m) => m.includes('outcome="thread-work-ended"'));
    expect(ended).toHaveLength(1);
    expect(ended[0]).toContain(`- ${thread} "Lime the brassica bed": task "Lime the brassica bed" (${child}) completed 40 minutes ago`);
    expect(ended[0]).toContain('A message of his on it still has no answer: give him that answer now');
    // No overdue note names the same thread in that pass: one line for it, and its stretch is recorded as woken.
    for (const m of sent.filter((x) => x.includes('outcome="threads-overdue"'))) expect(m).not.toContain(thread);
    const told = (await readThreads(lead.id)).threads.find((t) => t.id === thread)!;
    expect(told.endedTold).toEqual({ end: new Date(endedAt).toISOString(), at: new Date(endedAt + 40 * MIN).toISOString() });
    expect(told.recheck).toMatchObject({ why: 'reply' });
    expect(told.recheck?.pending).toBeUndefined();
  });
});
