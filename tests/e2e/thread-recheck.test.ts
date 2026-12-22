/**
 * A thread that sat too long with nothing from the node wakes the node, on a real server
 * (2026-11-07, the user: "one that has had no reply for this long, something must be wrong: the AI
 * should go and answer it, and if not, our system reminds"; src/core/org/thread-recheck.ts).
 * Each case has its own lead with a session; a pass is run by hand at a chosen time (the timer
 * only calls the same function). Covered: one note into the lead's session naming the overdue
 * threads, recorded on each thread before the send; no second note for the same stretch; the
 * thread shows to him through the real route once it stays overdue, and a pending one never does;
 * the lead's own answer on the thread starts a new stretch and takes it off the list; a summary
 * stamps `replyAt` and replaces the older answer on the card; nothing for a team or a session the
 * user stopped, nor while the org is off. And a message of his after a thread's summary holds the
 * lead's turn end (the Stop hook) until it rewrites the summary.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs/promises';
import type { Server } from 'node:http';
import { vi } from 'vitest';
import { createMockConstants } from '../helpers/mock-constants.js';
import { choiceOptions } from '../helpers/choice-card.js';
vi.mock('../../src/constants.js', () => createMockConstants('thread-recheck-e2e', { IS_EPHEMERAL: true }));
import { WALNUT_HOME } from '../../src/constants.js';
import { startServer, stopServer } from '../../src/web/server.js';
import { addTask, updateTaskRaw } from '../../src/core/task-manager.js';
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js';
import { executeOp } from '../../src/ops/index.js';
import { fileThreadMessage, readThreads, setThreadAnswers, writeThreadsFor } from '../../src/core/org/threads-store.js';
import { recordTold } from '../helpers/session-told.js';
import { _resetOrgEnabledForTesting } from '../../src/core/org/org-enabled.js';
import { runThreadRecheck, THREAD_RECHECK_SOURCE } from '../../src/core/org/thread-recheck.js';
import { cardView } from '../../src/core/org/thread-view.js';

let server: Server;
let root: string;
interface Lead { id: string; sid: string }
let n = 0;
async function newLead(): Promise<Lead> {
  const lead = (await addTask({ title: `VP ${++n}`, project: `RcProj${n}`, source: 'local', org_role: 'lead' } as never)).task;
  const sid = `trc-lead-${n}`;
  await createSessionRecord(sid, lead.id, `RcProj${n}`);
  return { id: lead.id, sid };
}
const run = async (lead: Lead, name: string, args: Record<string, unknown>) => {
  const out = await executeOp(name, args, { apiBase: root, origin: '__local__', callerMode: 'session', callerSid: lead.sid });
  if (!out.ok) throw new Error(out.message);
  return out.result as Record<string, any>;
};
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
async function shownOnRoute(lead: Lead): Promise<Record<string, boolean>> {
  const res = await fetch(`${root}/api/v1/tasks/${lead.id}/threads?open=1`);
  const body = await res.json() as { threads: Array<{ id: string; shown: boolean }> };
  return Object.fromEntries(body.threads.map((t) => [t.id, t.shown]));
}
// What each lead's session was told, taken by a CLI or not (tests/helpers/session-told.ts).
const toldLog = recordTold();
const notes = async (lead: Lead) => (await toldLog.rowsTo(lead.sid)).filter((m) => m.source === THREAD_RECHECK_SOURCE || m.message.includes('Walnut: threads'));

beforeAll(async () => {
  _resetOrgEnabledForTesting(true);
  server = await startServer({ port: 0, dev: true });
  root = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
afterAll(async () => { toldLog.stop(); _resetOrgEnabledForTesting(); await stopServer(); await fs.rm(WALNUT_HOME, { recursive: true, force: true }); });

describe('a thread with no reply for too long', () => {
  it('wakes its lead once with the thread named, then shows to him; a pending one never', async () => {
    const lead = await newLead();
    const late = (await fileThreadMessage(lead.id, { text: 'why is it still queued?', via: 'chat', at: ago(90) })).thread.id;
    const fresh = (await fileThreadMessage(lead.id, { text: 'and the extension?', via: 'chat', at: ago(5) })).thread.id;
    const handed = (await fileThreadMessage(lead.id, { text: 'build the phone button', via: 'chat', at: ago(120) })).thread.id;
    await run(lead, 'thread_update', { id: handed, state: 'pending', title: 'Phone button' });

    expect(await shownOnRoute(lead)).toMatchObject({ [late]: true, [fresh]: false, [handed]: false });
    expect(await runThreadRecheck()).toContain(lead.id);
    const sent = await notes(lead);
    expect(sent).toHaveLength(1);
    expect(sent[0].message).toContain(late);
    expect(sent[0].message).toContain('has no reply on this thread');
    // The note itself names only the overdue thread (a threads-tidy hint riding it may ask for the
    // fresh one's summary: that is its own line).
    const note = sent[0].message.split('<system-reminder>')[0];
    expect(note).not.toContain(fresh);
    expect(note).not.toContain(handed);
    const marked = (await readThreads(lead.id)).threads.find((t) => t.id === late)!;
    expect(marked.recheck).toMatchObject({ since: marked.messages[0].at, why: 'reply' });
    // It went in: no longer marked as on its way.
    expect(marked.recheck?.pending).toBeUndefined();
    expect(sent[0].message).toContain('kind="notification"');

    // The same stretch is not asked about again.
    expect(await runThreadRecheck()).not.toContain(lead.id);
    expect(await notes(lead)).toHaveLength(1);

    // The lead answers on the thread: a new stretch, no longer overdue, and the summary is the card.
    await setThreadAnswers(lead.id, new Map([[marked.messages[0].id, { text: 'It waits for a start slot.', at: new Date().toISOString() }]]));
    const res = await run(lead, 'thread_update', { id: late, reply: 'Waiting for a start slot; the cap is lifted in the next deploy.' });
    const after = (await readThreads(lead.id)).threads.find((t) => t.id === late)!;
    expect(after).toMatchObject({ state: 'answered', replyAt: expect.any(String) });
    expect(res).toBeTruthy();
    expect(cardView(after).unread).toEqual([]);
    expect(await runThreadRecheck()).not.toContain(lead.id);
  });

  it('needs threads stay unchanged at four hours, are checked once after a day, and checked-only writes do not repeat it', async () => {
    const lead = await newLead();
    const opened = await run(lead, 'thread_create', { title: 'Pick a release date', text: 'Which date works for you? The release can go out on May 3 or May 10; both pass the freeze.', from: 'node', user_kind: 'user_own', user_kind_why: 'The user asked to choose a release date', options: choiceOptions('Ship it on May 3', 'Ship it on May 10') });
    const id = (opened.thread as { id: string }).id;
    const original = (await readThreads(lead.id)).threads.find((t) => t.id === id)!;
    const at = Date.parse(original.updatedAt);
    const hour = 3600_000;
    expect(await runThreadRecheck(at + 4 * hour)).not.toContain(lead.id);
    expect(await notes(lead)).toHaveLength(0);
    expect(await runThreadRecheck(at + 24 * hour)).toContain(lead.id);
    expect(await notes(lead)).toHaveLength(1);
    const checked = (await readThreads(lead.id)).threads.find((t) => t.id === id)!;
    expect(checked.updatedAt).toBe(original.updatedAt);
    expect(checked.reply).toBe(original.reply);
    expect(checked.recheck?.pending).toBeUndefined();
    expect((await notes(lead))[0].message).toContain('If nothing changed, leave the thread unchanged');
    // Even when the node writes again, the persisted reminder time keeps the daily gap.
    await run(lead, 'thread_update', { id, state: 'needs', reply: 'Which date works for you? The release can go out on May 3 or May 10.', options: choiceOptions('Ship it on May 3', 'Ship it on May 10') });
    expect(await runThreadRecheck(at + 28 * hour)).not.toContain(lead.id);
    expect(await notes(lead)).toHaveLength(1);
    const work = (await addTask({ title: 'Release', project: `RcProj${n}`, source: 'local' } as never)).task;
    await updateTaskRaw(work.id, { due_date: new Date(at + 122 * hour).toISOString() });
    await run(lead, 'thread_update', { id, add_tasks: [work.id] });
    expect(await runThreadRecheck(at + 72 * hour)).toContain(lead.id);
    // No further write: no repeated reminder for that stretch, even days later.
    expect(await runThreadRecheck(at + 96 * hour)).not.toContain(lead.id);
    expect(await runThreadRecheck(at + 97 * hour)).not.toContain(lead.id);
    expect(await runThreadRecheck(at + 98 * hour)).toContain(lead.id);
    expect((await notes(lead)).at(-1)!.message).toContain('a linked task is due');
    expect(await runThreadRecheck(at + 99 * hour)).not.toContain(lead.id);
  });

  it('a handoff answer on a working thread stays out of his view until the lead gives it a state', async () => {
    const lead = await newLead();
    const id = (await fileThreadMessage(lead.id, { text: 'can it skip opening the app?', via: 'chat', at: ago(1) })).thread.id;
    await run(lead, 'thread_update', { id, state: 'working', title: 'Skip opening the app' });
    const msgId = (await readThreads(lead.id)).threads.find((t) => t.id === id)!.messages[0].id;
    await setThreadAnswers(lead.id, new Map([[msgId, { text: 'Both went to the action button team.', at: new Date().toISOString() }]]));
    expect((await shownOnRoute(lead))[id]).toBe(false);
    await run(lead, 'thread_update', { id, reply: 'iOS allows it; a new build ships it.' });
    expect((await shownOnRoute(lead))[id]).toBe(true);
  });

  it('nothing for a team the user stopped (even with no member to bring back) or a session he stopped', async () => {
    const stoppedTeam = await newLead();
    await fileThreadMessage(stoppedTeam.id, { text: 'is the build green?', via: 'chat', at: ago(120) });
    // Review 2026-11-07: a stop records only members with something to resume, so a lead with none has members: [].
    await updateTaskRaw(stoppedTeam.id, { team_stop: { at: new Date().toISOString(), by: 'human', when: 'now', members: [] } } as never);
    const stoppedSession = await newLead();
    await fileThreadMessage(stoppedSession.id, { text: 'is the deploy out?', via: 'chat', at: ago(120) });
    await updateSessionRecord(stoppedSession.sid, { process_status: 'stopped', status_reason: 'user_stopped' } as never);
    const woken = await runThreadRecheck();
    expect(woken).not.toContain(stoppedTeam.id);
    expect(woken).not.toContain(stoppedSession.id);
    expect(await notes(stoppedTeam)).toHaveLength(0);
    expect(await notes(stoppedSession)).toHaveLength(0);
    // His view still says it waits too long.
    expect((await shownOnRoute(stoppedSession))[(await readThreads(stoppedSession.id)).threads[0].id]).toBe(true);
  });

  it('a working thread he does not see waits while the lead\'s own wait clock runs; the next repeat waits longer (2026-11-23)', async () => {
    const lead = await newLead();
    const now = Date.now();
    const at = (min: number) => new Date(now - min * 60_000).toISOString();
    // His ask, the lead's answer he read, then only the lead's own write 40 minutes ago.
    const quiet = {
      id: 'th-0e2e0aaaa001', title: 'Land the fix', state: 'working', by: `task:${lead.id}`, createdAt: at(60), updatedAt: at(40),
      messages: [{ id: 'tm-0e2e0aaaa001', at: at(60), text: 'land it please', via: 'chat', answer: { at: at(59), text: 'On it.' }, readAt: at(58) }],
    };
    await writeThreadsFor(lead.id, (cur) => ({ file: { ...cur, threads: [...cur.threads, quiet as never] }, out: undefined }));
    expect((await shownOnRoute(lead))[quiet.id]).toBe(false);
    await updateTaskRaw(lead.id, { phase: 'WAITING', wait_until: new Date(now + 2 * 3600_000).toISOString() } as never);
    expect(await runThreadRecheck(now)).not.toContain(lead.id);
    expect(await notes(lead)).toHaveLength(0);
    // No clock, no background work, no trigger: the lead is asked.
    await updateTaskRaw(lead.id, { phase: 'IN_PROGRESS', wait_until: '' } as never);
    expect(await runThreadRecheck(now)).toContain(lead.id);
    expect(await notes(lead)).toHaveLength(1);
    // The lead writes "still waiting": a new stretch, but the repeat waits an hour after the reminder, not 30 minutes after the write.
    await writeThreadsFor(lead.id, (cur) => ({ file: { ...cur, threads: cur.threads.map((t) => (t.id === quiet.id ? { ...t, updatedAt: new Date(now + 5 * 60_000).toISOString() } : t)) }, out: undefined }));
    expect(await runThreadRecheck(now + 40 * 60_000)).not.toContain(lead.id);
    expect(await runThreadRecheck(now + 60 * 60_000)).toContain(lead.id);
    expect((await readThreads(lead.id)).threads.find((t) => t.id === quiet.id)!.recheck).toMatchObject({ repeats: 1 });
  });

  it('nothing while the org is off', async () => {
    const lead = await newLead();
    await fileThreadMessage(lead.id, { text: 'is the deploy done?', via: 'chat', at: ago(120) });
    _resetOrgEnabledForTesting(false);
    try {
      expect(await runThreadRecheck()).toEqual([]);
      expect(await notes(lead)).toHaveLength(0);
    } finally {
      _resetOrgEnabledForTesting(true);
    }
  });
});

describe('his message outdates a thread summary', () => {
  // 2026-11-08, the user: "I already replied, but this thread is not updated at all"; "Walnut needs to
  // make sure it doesn't happen". The lead's Stop hook names the thread until it rewrites the summary.
  const stopHook = async (lead: Lead) => {
    const res = await fetch(`${root}/api/v1/me/open?hook=stop`, { headers: { 'x-walnut-caller-sid': lead.sid } })
    return ((await res.json()) as { stop: { reason?: string; threads?: string[] } | null }).stop
  }

  it('holds the turn end with the thread named, shows the card stale, and lets go once rewritten', async () => {
    const { resetSummaryNudges } = await import('../../src/core/org/thread-summary-stop.js')
    resetSummaryNudges()
    const lead = await newLead()
    const id = (await fileThreadMessage(lead.id, { text: 'who is on the home PC?', via: 'chat', at: ago(20) })).thread.id
    await run(lead, 'thread_update', { id, title: 'Home PC sign-in', reply: 'Is it you on the home PC?', state: 'answered' })
    expect(await stopHook(lead)).toBeNull()

    await fileThreadMessage(lead.id, { text: 'yes, it is me', via: 'follow-up', threadId: id, at: new Date().toISOString() })
    const held = await stopHook(lead)
    expect(held?.threads).toEqual([id])
    expect(held?.reason).toContain(`${id} "Home PC sign-in": its summary is older than his message`)
    const t = (await readThreads(lead.id)).threads.find((x) => x.id === id)!
    expect(cardView(t).summary).toMatchObject({ by: 'node', stale: true })

    // A state alone does not count as a rewrite.
    await run(lead, 'thread_update', { id, state: 'working' })
    expect((await stopHook(lead))?.threads).toEqual([id])
    // Asked twice for one message of his at most: never an endless loop.
    expect(await stopHook(lead)).toBeNull()

    resetSummaryNudges()
    await run(lead, 'thread_update', { id, reply: 'It is you: the read-only check starts now.', state: 'answered' })
    expect(await stopHook(lead)).toBeNull()
    expect(cardView((await readThreads(lead.id)).threads.find((x) => x.id === id)!).summary.stale).toBeUndefined()
  })

  it('a summary written before replyAt existed stays stale through a state-only write (review 2026-11-08)', async () => {
    const { resetSummaryNudges } = await import('../../src/core/org/thread-summary-stop.js')
    resetSummaryNudges()
    const lead = await newLead()
    // As an older build left it: a summary with no replyAt, then his answer filed as the last write.
    const legacy = { version: 1, taskId: lead.id, threads: [{
      id: 'th-00000000aea1', title: 'Is it you', titled: true, state: 'needs', reply: 'Is it you on the home PC?',
      createdAt: ago(30), updatedAt: ago(10), by: 'human',
      messages: [
        { id: 'tm-00000000aea1', at: ago(30), text: 'who is on the home PC?', via: 'chat', answer: { at: ago(29), text: 'Is it you?' } },
        { id: 'tm-00000000aea2', at: ago(10), text: 'yes, it is me', via: 'follow-up' },
      ],
    }] }
    await fs.mkdir(`${WALNUT_HOME}/org/threads`, { recursive: true })
    await fs.writeFile(`${WALNUT_HOME}/org/threads/${lead.id}.json`, JSON.stringify(legacy))
    await run(lead, 'thread_update', { id: 'th-00000000aea1', state: 'answered' })
    expect((await stopHook(lead))?.threads).toEqual(['th-00000000aea1'])
    const t = (await readThreads(lead.id)).threads[0]
    expect(t.replyAt).toBe(legacy.threads[0].messages[0].answer!.at)
    expect(cardView(t).summary).toMatchObject({ stale: true })
  })

  it('an answered thread he wrote after is named once per message of his, across a restart', async () => {
    // 2026-11-20, Main: the same 7 threads named at every turn end for his one message at 08:09Z
    // that touched none of them; the memory of having named them lived in the process, and the
    // server restarts at every deploy.
    const { resetSummaryNudges } = await import('../../src/core/org/thread-summary-stop.js')
    resetSummaryNudges()
    const lead = await newLead()
    const a = (await fileThreadMessage(lead.id, { text: 'what does the nightly job start?', via: 'chat', at: ago(30) })).thread.id
    await run(lead, 'thread_update', { id: a, title: 'Nightly job', reply: 'Each run starts fresh.', state: 'answered' })
    const later = async () => {
      const c = (await fileThreadMessage(lead.id, { text: 'the red Not delivered line again', via: 'chat', at: new Date().toISOString() })).thread
      return c.id
    }
    const c = await later()
    const first = await stopHook(lead)
    expect(first?.threads).toContain(a)
    expect(first?.reason).toContain('the user wrote to you after these answers')
    // The node answers his new message and leaves the nightly thread as it is.
    await run(lead, 'thread_update', { id: c, title: 'Not delivered line', reply: 'Looking at why it reads red.', state: 'answered' })
    // The next turn end, after a restart, with no new message of his: not held.
    resetSummaryNudges()
    expect(await stopHook(lead)).toBeNull()
    resetSummaryNudges()
    expect(await stopHook(lead)).toBeNull()
    // His next message names it again.
    await new Promise((r) => setTimeout(r, 5))
    const c2 = await later()
    expect((await stopHook(lead))?.threads).toContain(a)
    expect(c2).toBeTruthy()
  })

  it('a worker is never held for threads', async () => {
    const worker = (await addTask({ title: 'Worker', project: 'RcWorker', source: 'local' } as never)).task
    await createSessionRecord('trc-worker', worker.id, 'RcWorker')
    const res = await fetch(`${root}/api/v1/me/open?hook=stop`, { headers: { 'x-walnut-caller-sid': 'trc-worker' } })
    expect(((await res.json()) as { stop: unknown }).stop).toBeNull()
  })
})
