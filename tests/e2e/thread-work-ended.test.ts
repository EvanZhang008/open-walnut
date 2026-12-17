/**
 * A thread's owner is told when the work the thread is with ended, on a real server (experiment
 * threads_work_ended_tell; src/core/org/thread-work-ended.ts, the note of thread-recheck.ts).
 *
 * A lead with a session keeps a thread that names a child task and sets it aside as handed on. The
 * child completes. With the switch off a pass of the thread reminder sends nothing (a pending
 * thread is never overdue). With it on, the pass six minutes after the end puts ONE note in the
 * lead's session naming that thread and the task, recorded on the thread without moving its clock;
 * a second pass sends nothing; and once the lead writes the thread, nothing is due.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import fs from 'node:fs/promises';
import type { Server } from 'node:http';
import { createMockConstants } from '../helpers/mock-constants.js';
vi.mock('../../src/constants.js', () => createMockConstants('thread-work-ended-e2e', { IS_EPHEMERAL: true }));
import { WALNUT_HOME } from '../../src/constants.js';
import { startServer, stopServer } from '../../src/web/server.js';
import { addTask, completeTask, getTask } from '../../src/core/task-manager.js';
import { createSessionRecord } from '../../src/core/session-tracker.js';
import { executeOp } from '../../src/ops/index.js';
import { fileThreadMessage, readThreads } from '../../src/core/org/threads-store.js';
import { getQueue } from '../../src/core/session-message-queue.js';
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
  return { id: lead.id, sid, project };
}
const run = async (lead: Lead, name: string, args: Record<string, unknown>) => {
  const out = await executeOp(name, args, { apiBase: root, origin: '__local__', callerMode: 'session', callerSid: lead.sid });
  if (!out.ok) throw new Error(out.message);
  return out.result as Record<string, any>;
};
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
// The same reader as the overdue note's e2e (thread-recheck.test.ts): by its source, or by the envelope's sender.
const notes = async (lead: Lead) => (await getQueue(lead.sid)).filter((m) => m.source === THREAD_RECHECK_SOURCE || m.message.includes('Walnut: threads'));
const flag = async (on: boolean) => {
  const res = await fetch(`${root}/api/config`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ experimental: { threads_work_ended_tell: on } }) });
  expect(res.status).toBe(200);
};
const MIN = 60_000;

/** A lead's thread handed to a child task and set aside, then the child completed. */
async function handedAndDone(title: string): Promise<{ lead: Lead; thread: string; child: string; endedAt: number }> {
  const lead = await newLead();
  const thread = (await fileThreadMessage(lead.id, { text: `please ${title.toLowerCase()}`, via: 'chat', at: ago(120) })).thread.id;
  const child = (await addTask({ title, project: lead.project, source: 'local', parent_task_id: lead.id } as never)).task;
  await run(lead, 'thread_update', { id: thread, state: 'pending', title, add_tasks: [child.id] });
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
afterAll(async () => { _resetOrgEnabledForTesting(); await stopServer(); await fs.rm(WALNUT_HOME, { recursive: true, force: true }); });

describe('a thread whose child task completed', () => {
  it('with the switch off nothing is sent and nothing is marked', async () => {
    await flag(false);
    const { lead, thread, endedAt } = await handedAndDone('Mulch the raspberry rows');
    expect(Number.isFinite(endedAt)).toBe(true);
    expect(await runThreadRecheck(endedAt + 6 * MIN)).not.toContain(lead.id);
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

    expect(await runThreadRecheck(endedAt + 6 * MIN)).toContain(lead.id);
    const sent = await notes(lead);
    expect(sent).toHaveLength(1);
    const note = sent[0].message.split('<system-reminder>')[0];
    expect(note).toContain('kind="notification"');
    expect(note).toContain('outcome="threads-overdue"');
    expect(note).toContain('note="threads whose work ended"');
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
});
