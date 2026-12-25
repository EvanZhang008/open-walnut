/**
 * A task listed on threads of a lead makes progress, and nothing asks the lead to update those
 * threads, on a real server (2026-12-21: a task listed on two of a lead's threads made Walnut ask the
 * lead to write both at every merge and every progress, though nothing they wait on changed; the
 * retired experiment threads_work_ended_tell, src/core/org/thread-recheck.ts).
 *
 * With every part of Threads on by its own switch (and the retired switch too, as an old config keeps
 * it), and the change status read, the lead keeps two threads that list one
 * child task, both answered and set aside as handed on. A pass of the thread reminder runs first, so
 * whatever the threads' own state asks is sent before the child moves. Then the child ends a turn,
 * its change is read merged and deployed (stamped as the change watcher of 2026-12-18 stamped an
 * end, so the retired rule would have read it), and later it completes: no pass after any of that puts a
 * line about either thread in the lead's session, neither as a note of its own nor riding its next
 * message. The lead hears the child's news through the child's own channels, never as a thread chore.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import fs from 'node:fs/promises';
import type { Server } from 'node:http';
import { createMockConstants } from '../helpers/mock-constants.js';
import { EXPERIMENTAL_FEATURES, needsThreads } from '../../src/core/experimental.js';
vi.mock('../../src/constants.js', () => createMockConstants('thread-listed-task-quiet-e2e', { IS_EPHEMERAL: true }));
import { WALNUT_HOME } from '../../src/constants.js';
import { startServer, stopServer } from '../../src/web/server.js';
import { addTask, completeTask, updateTask, updateTaskRaw } from '../../src/core/task-manager.js';
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js';
import { executeOp } from '../../src/ops/index.js';
import { fileThreadMessage, readThreads, setThreadAnswers } from '../../src/core/org/threads-store.js';
import { recordTold } from '../helpers/session-told.js';
import { ridingKeys, ridingLine } from '../../src/core/sessions/status-riding.js';
import { _resetOrgEnabledForTesting } from '../../src/core/org/org-enabled.js';
import { runThreadRecheck, THREAD_RECHECK_SOURCE } from '../../src/core/org/thread-recheck.js';

let server: Server;
let root: string;
const MIN = 60_000;
const CR = 'https://review.acme.dev/r/7';

beforeAll(async () => {
  _resetOrgEnabledForTesting(true);
  server = await startServer({ port: 0, dev: true });
  root = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  // Every part of Threads by its own switch, the retired one that told a thread's owner of its work's end, and the change status read.
  const experimental = { ...Object.fromEntries(EXPERIMENTAL_FEATURES.filter((f) => needsThreads(f.id)).map((f) => [f.id, true])), threads: true, threads_work_ended_tell: true, change_status: true };
  const res = await fetch(`${root}/api/config`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ experimental }) });
  expect(res.status).toBe(200);
});
afterAll(async () => { told.stop(); _resetOrgEnabledForTesting(); await stopServer(); await fs.rm(WALNUT_HOME, { recursive: true, force: true }); });

/** Every line about these threads that reached the lead's session: its queue, and what rides its next message. */
// What the lead was told, recorded as stored: its queue alone loses a row a CLI already took (tests/helpers/session-told.ts).
const told = recordTold();
async function threadLines(sid: string, threads: readonly string[]): Promise<string[]> {
  const queued = (await told.rowsTo(sid)).filter((m) => m.source === THREAD_RECHECK_SOURCE || threads.some((id) => m.message.includes(id))).map((m) => m.message);
  const riding = ridingKeys(sid).map((k) => ridingLine(sid, k) ?? '').filter((l) => threads.some((id) => l.includes(id)));
  return [...queued, ...riding];
}

describe('a task listed on two threads of its lead', () => {
  it('its turn end, its merged and deployed change and its completion ask the lead for no thread write', async () => {
    const project = 'OrchardQuiet';
    const lead = (await addTask({ title: 'VP Orchard', project, source: 'local', org_role: 'lead' } as never)).task;
    const sid = 'tltq-lead-1';
    await createSessionRecord(sid, lead.id, project);
    // Between turns with its CLI alive: a note would go in now.
    await updateSessionRecord(sid, { process_status: 'idle', provider: 'cli' } as never);
    const run = async (name: string, args: Record<string, unknown>) => {
      const out = await executeOp(name, args, { apiBase: root, origin: '__local__', callerMode: 'session', callerSid: sid });
      if (!out.ok) throw new Error(out.message);
    };

    const child = (await addTask({ title: 'Build the bean trellis', project, source: 'local', parent_task_id: lead.id } as never)).task;
    const threads: string[] = [];
    for (const words of ['please build the bean trellis', 'and net the trellis against birds']) {
      const filed = (await fileThreadMessage(lead.id, { text: words, via: 'chat', at: new Date(Date.now() - 30 * MIN).toISOString() })).thread;
      await setThreadAnswers(lead.id, new Map([[filed.messages[0].id, { text: 'The trellis task does it.', at: new Date().toISOString() }]]));
      await run('thread_update', { id: filed.id, state: 'pending', title: words.slice(0, 40), add_tasks: [child.id] });
      threads.push(filed.id);
    }
    const listed = (await readThreads(lead.id)).threads.filter((t) => threads.includes(t.id));
    expect(listed).toHaveLength(2);
    for (const t of listed) expect(t.tasks).toContain(child.id);

    // Whatever the threads' own state asks goes first; the child has not moved yet.
    const t0 = Date.now();
    await runThreadRecheck(t0);
    const before = await threadLines(sid, threads);

    // Its turn ends with progress, and its change is read merged and deployed.
    await new Promise((r) => setTimeout(r, 25));
    await updateTask(child.id, { phase: 'IN_PROGRESS' });
    await updateTask(child.id, { phase: 'NEED_ACTION' });
    const at = new Date().toISOString();
    await updateTaskRaw(child.id, { change_status: { [CR]: {
      provider: 'acme:reviews', url: CR, label: 'CR-7', checkedAt: at, review: { state: 'merged' },
      deploy: { pipeline: 'trellis', stages: [{ name: 'prod', status: 'done' }] }, ends: { review: at, reviewIs: 'merged', deploy: at },
    } } } as never);
    for (const later of [6, 30, 120]) {
      expect(await runThreadRecheck(t0 + later * MIN), `pass ${later} min after the merge`).not.toContain(lead.id);
    }
    expect(await threadLines(sid, threads)).toEqual(before);

    // It completes: the lead hears it as the child's own news, never as a thread reminder.
    const reminders = async () => (await told.rowsTo(sid)).filter((m) => m.source === THREAD_RECHECK_SOURCE).length;
    const remindersBefore = await reminders();
    await completeTask(child.id);
    for (const later of [6, 30, 120]) {
      expect(await runThreadRecheck(Date.now() + later * MIN), `pass ${later} min after the completion`).not.toContain(lead.id);
    }
    expect(await reminders()).toBe(remindersBefore);
  });

  it('the count of a pass answers over its route, ids and counts only', async () => {
    const asked = await fetch(`${root}/api/v1/thread-note-count?every=1`);
    expect(asked.status).toBe(200);
    const body = await asked.json() as { reasons: string[]; nodes: Array<{ named: Record<string, number> }> };
    expect(body.reasons).toEqual(['unseen', 'wip']);
    for (const n of body.nodes) expect(Object.keys(n.named).sort()).toEqual(['lines', 'overdue']);
    const totals = await (await fetch(`${root}/api/v1/thread-note-count?every=1&totals=1`)).json() as Record<string, unknown>;
    expect(Object.keys(totals).sort()).toEqual(['at', 'reasons', 'totals']);
    expect((await fetch(`${root}/api/v1/thread-note-count?at=soon`)).status).toBe(400);
  });
});
