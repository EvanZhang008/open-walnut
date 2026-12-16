/**
 * A completed task's answered threads close by themselves into Done (experiment
 * threads_complete_task_closes, src/core/org/thread-complete-close.ts): each condition and each
 * refusal, the 24 hour edges, the cap per pass, a reopen that never closes again for the same
 * completion, and nothing of his marked read. Invented garden data.
 */
import { afterEach, describe, expect, it } from 'vitest';
import * as model from '../../../src/core/org/threads-model.js';
import {
  COMPLETE_CLOSE_AFTER_MS, COMPLETE_CLOSE_QUIET_MS, COMPLETE_CLOSES_MAX, COMPLETE_CLOSE_STAYS, completeCloseFile, completeCloseVerdict,
  COMPLETE_CLOSE_WHY, completeTaskStay, type CompleteTask,
} from '../../../src/core/org/thread-complete-close.js';
import { reopenSettled, settledByWalnut, SETTLE_STAYS, UNSEEN_STAYS, waitsOnHim, type SettleTask } from '../../../src/core/org/thread-settle.js';
import { ARCHIVE_AFTER_MS, closedAsFinished, setDoneKindRead, threadGroupOf } from '../../../src/core/org/thread-groups.js';
import { EXPERIMENTAL_FEATURES } from '../../../src/core/experimental.js';

const DAY = 24 * 3600_000;
const NOW = Date.UTC(2026, 11, 10, 9, 0, 0);
const iso = (msAgo: number) => new Date(NOW - msAgo).toISOString();
const DONE_AT = iso(3 * DAY);
const task = (extra: Partial<CompleteTask> = {}): CompleteTask => ({ id: 'bed', phase: 'COMPLETE', completed_at: DONE_AT, ...extra });

/** One answered thread of task `bed`, its question and answer `ago` ms before NOW. */
function thread(id: string, extra: Partial<model.OrgThread> = {}, ago = 2 * DAY): model.OrgThread {
  return {
    id, title: `Mulch for ${id}`, state: 'answered', createdAt: iso(ago + 60_000), updatedAt: iso(ago), by: 'task:bed', reply: 'Straw, five cm deep.', replyAt: iso(ago),
    messages: [{ id: `tm-${id}`, at: iso(ago + 60_000), text: 'Should the bed get mulch?', via: 'chat', answer: { text: 'Straw, five cm deep.', at: iso(ago) } }],
    ...extra,
  };
}
const fileOf = (...threads: model.OrgThread[]): model.ThreadsFile => ({ version: 1, taskId: 'bed', threads });
const verdict = (t: model.OrgThread, k: CompleteTask = task(), extra: { tasks?: ReadonlyMap<string, SettleTask>; now?: number } = {}) =>
  completeCloseVerdict(t, fileOf(t), k, { now: extra.now ?? NOW, ...(extra.tasks ? { tasks: extra.tasks } : {}) });

describe('a completed task\'s answered threads close into Done (threads_complete_task_closes)', () => {
  afterEach(() => setDoneKindRead(() => ({ counts: false, group: false })));

  it('the experiment is registered off, with a short summary', () => {
    const f = EXPERIMENTAL_FEATURES.find((x) => x.id === 'threads_complete_task_closes') as { default: boolean; summary?: string } | undefined;
    expect(f?.default).toBe(false);
    expect((f?.summary ?? '').length).toBeGreaterThan(0);
    expect((f?.summary ?? '').length).toBeLessThanOrEqual(120);
  });

  it('closes an answered, quiet thread of a task complete for a day: by Walnut, its reason, nothing of his marked', () => {
    const t = thread('th-mint');
    expect(verdict(t)).toEqual({ closes: true });
    const r = completeCloseFile(fileOf(t), task(), { now: NOW });
    expect(r.closed).toEqual(['th-mint']);
    const c = r.file.threads[0]!;
    expect(c.closed).toEqual({ how: 'acked', at: new Date(NOW).toISOString(), by: 'agent', settled: 'complete', why: COMPLETE_CLOSE_WHY });
    // No date in the stored sentence: the closed row shows when it closed.
    expect(c.closed!.why).toBe('Its task was completed.');
    expect(c.completeClosed).toBe(DONE_AT);
    // Nothing of his read, known or reacted; the messages as they were.
    expect(c.messages).toEqual(t.messages);
    expect(c.known).toBeUndefined();
    expect(c.reactedAt).toBeUndefined();
    expect(c.messages.every((m) => m.readAt === undefined)).toBe(true);
    // In Done, and kept from every prune while he has not read it.
    expect(closedAsFinished(c)).toBe(true);
    expect(model.closedKept(c)).toBe(true);
    expect(model.sweepClosed(r.file, iso(-30 * DAY)).dropped).toBe(0);
    // With no summary over it, its unread answer keeps it the same way.
    const bare = completeCloseFile(fileOf(thread('th-mint', { reply: undefined, replyAt: undefined })), task(), { now: NOW }).file;
    expect(model.closedKept(bare.threads[0]!)).toBe(true);
    // His words open it again, as any close Walnut made by itself.
    expect(settledByWalnut(c)).toBe(true);
  });

  it('every refusal reason is a named stay', () => {
    expect(COMPLETE_CLOSE_STAYS).toEqual(['node', 'not_complete', 'no_completion', 'too_recent', 'closed', 'not_answered', 'recent', 'reopened', 'his_words', 'decision', 'owed', 'waits']);
  });

  it('the task: Main and a lead never count; not complete, no completion time, or complete under a day stays', () => {
    const t = thread('th-sage');
    expect(verdict(t, task({ org_role: 'lead' }))).toEqual({ closes: false, why: 'node' });
    expect(verdict(t, task({ org_role: 'main' }))).toEqual({ closes: false, why: 'node' });
    // Every org node, not a list of two: a router too (thread-ended.ts hasOrgRole).
    expect(verdict(t, task({ org_role: 'router' }))).toEqual({ closes: false, why: 'node' });
    expect(verdict(t, task({ phase: 'IN_PROGRESS' }))).toEqual({ closes: false, why: 'not_complete' });
    expect(verdict(t, task({ completed_at: undefined }))).toEqual({ closes: false, why: 'no_completion' });
    expect(verdict(t, task({ completed_at: iso(2 * 3600_000) }))).toEqual({ closes: false, why: 'too_recent' });
  });

  it('the 24 hour edges: the task complete exactly a day, the thread quiet exactly a day, close; a millisecond less stays', () => {
    expect(completeTaskStay(task({ completed_at: iso(COMPLETE_CLOSE_AFTER_MS) }), NOW)).toBeNull();
    expect(completeTaskStay(task({ completed_at: iso(COMPLETE_CLOSE_AFTER_MS - 1) }), NOW)).toBe('too_recent');
    expect(verdict(thread('th-dill', {}, COMPLETE_CLOSE_QUIET_MS))).toEqual({ closes: true });
    expect(verdict(thread('th-dill', {}, COMPLETE_CLOSE_QUIET_MS - 1))).toEqual({ closes: false, why: 'recent' });
    // Any newer write keeps it a day more: his message, the node's answer, a summary write, a change.
    const old = thread('th-dill');
    const msg = old.messages[0]!;
    expect(verdict({ ...old, messages: [...old.messages, { id: 'tm-new', at: iso(3600_000), text: 'thanks', via: 'chat' }] }).closes).toBe(false);
    expect(verdict({ ...old, messages: [{ ...msg, answer: { ...msg.answer!, at: iso(3600_000) } }] })).toEqual({ closes: false, why: 'recent' });
    expect(verdict({ ...old, replyAt: iso(3600_000) })).toEqual({ closes: false, why: 'recent' });
    expect(verdict({ ...old, updatedAt: iso(3600_000) })).toEqual({ closes: false, why: 'recent' });
  });

  it('the thread: closed, moved, merged, or not answered stays', () => {
    expect(verdict(thread('th-a', { closed: { how: 'acked', at: iso(DAY), by: 'human' } })).closes).toBe(false);
    expect(verdict(thread('th-a', { closed: { how: 'acked', at: iso(DAY), by: 'agent' }, movedTo: { task: 'vp', title: 'Garden VP', at: iso(DAY), by: 'agent' } }))).toEqual({ closes: false, why: 'closed' });
    for (const state of ['needs', 'working', 'pending', 'new'] as const) expect(verdict(thread('th-a', { state })).closes, state).toBe(false);
    expect(verdict(thread('th-a', { state: 'working' }))).toEqual({ closes: false, why: 'not_answered' });
  });

  it('nothing waits on him or on the node: a decision, an ask owner, his question unanswered or on holding words, his reply on its way', () => {
    expect(verdict(thread('th-b', { options: [{ id: 'o1', label: 'Straw' }, { id: 'o2', label: 'Bark' }] }))).toEqual({ closes: false, why: 'decision' });
    // An ask owner on an answered thread is no decision to the read nor to a node's close (thread-owed.ts):
    // the settle rule (waitsOnHim) keeps it open here.
    expect(verdict(thread('th-b', { askOwner: { task: 'bed', at: iso(2 * DAY), by: 'task:bed' } }))).toEqual({ closes: false, why: 'waits', waits: 'decision' });
    // A decision asked in another task: owned there (askOwner), or read so by his view (nodeView's askedIn, through extras).
    expect(verdict(thread('th-b', { askOwner: { task: 'fence', decision: 'd-fence', at: iso(2 * DAY), by: 'task:fence' } }))).toEqual({ closes: false, why: 'waits', waits: 'decision' });
    const asks = thread('th-b');
    const extras = new Map([[asks.id, { askedIn: { task: 'fence', title: 'Mend the fence', ask: 'Wood or wire?', via: 'owner' as const } }]]);
    expect(completeCloseVerdict(asks, fileOf(asks), task(), { now: NOW, extras })).toEqual({ closes: false, why: 'waits', waits: 'decision' });
    expect(completeCloseFile(fileOf(asks), task(), { now: NOW, extras }).closed).toEqual([]);
    const asked = thread('th-b');
    const open = { ...asked, messages: [...asked.messages, { id: 'tm-q2', at: iso(2 * DAY - 1_000), text: 'And how thick should the straw be?', via: 'chat' as const }] };
    expect(verdict(open)).toEqual({ closes: false, why: 'owed' });
    const sent = { ...asked, messages: [...asked.messages, { id: 'tm-r', at: iso(2 * DAY - 1_000), text: 'Use bark instead.', via: 'follow-up' as const, delivery: { state: 'pending' as const } }] } as model.OrgThread;
    expect(verdict(sent).closes).toBe(false);
  });

  it('a watched or snoozed thread, and one listing a task still open, stay (waitsOnHim)', () => {
    expect(verdict(thread('th-c', { watched: { at: iso(3 * DAY), by: 'human' } }))).toMatchObject({ closes: false, why: 'waits', waits: 'watched' });
    // Snoozed after its answer (an older snooze is undone by the news since).
    expect(verdict(thread('th-c', { snoozed: { until: iso(-DAY), at: iso(2 * DAY - 1_000), by: 'human' } }))).toMatchObject({ closes: false, why: 'waits', waits: 'watched' });
    const tasks = new Map<string, SettleTask>([['fence', { id: 'fence', phase: 'IN_PROGRESS' }], ['gate', { id: 'gate', phase: 'COMPLETE' }]]);
    expect(verdict(thread('th-c', { tasks: ['fence'] }), task(), { tasks })).toMatchObject({ closes: false, why: 'waits', waits: 'running' });
    expect(verdict(thread('th-c', { tasks: ['gate'] }), task(), { tasks })).toEqual({ closes: true });
  });

  it('what he read being unclear never keeps it: a proof only its summary names, an answer filed under two threads (UNSEEN_STAYS)', () => {
    // One fixture per unseen stay: a new member of UNSEEN_STAYS fails here until it has one.
    const proof = thread('th-fern', { reply: 'Straw is down: /tmp/garden/straw.mp4' });
    const twin = thread('th-moss');
    const shared = fileOf(thread('th-reed'), { ...twin, messages: [{ ...twin.messages[0]!, text: 'And the path?' }] });
    const cases: Record<string, { t: model.OrgThread; file: model.ThreadsFile }> = {
      proof_unseen: { t: proof, file: fileOf(proof) },
      shared_answer: { t: shared.threads[0]!, file: shared },
    };
    expect(Object.keys(cases).sort()).toEqual([...UNSEEN_STAYS].sort());
    for (const [why, { t, file }] of Object.entries(cases)) {
      // The settled rule and a done thread's day still stay on it: they rest on what he saw.
      expect(waitsOnHim(t, file, { now: NOW }), why).toBe(why);
      expect(completeCloseVerdict(t, file, task(), { now: NOW }), why).toEqual({ closes: true });
      const c = completeCloseFile(file, task(), { now: NOW }).file.threads.find((x) => x.id === t.id)!;
      expect(c.closed?.settled, why).toBe('complete');
      // Unread still: kept in Done until he read it.
      expect(model.closedKept(c), why).toBe(true);
      expect(c.known, why).toBeUndefined();
    }
    for (const why of UNSEEN_STAYS) expect(SETTLE_STAYS).toContain(why);
  });

  it('an unclear read never hides a real wait: watched, or a listed task still open, stays whatever its proof', () => {
    // Passing the unseen stays is safe only while waitsOnHim asks them last: these pin that order.
    const proof = { reply: 'Straw is down: /tmp/garden/straw.mp4' };
    expect(verdict(thread('th-fern', { ...proof, watched: { at: iso(3 * DAY), by: 'human' } }))).toMatchObject({ closes: false, why: 'waits', waits: 'watched' });
    const tasks = new Map<string, SettleTask>([['fence', { id: 'fence', phase: 'IN_PROGRESS' } as SettleTask]]);
    expect(verdict(thread('th-fern', { ...proof, tasks: ['fence'] }), task(), { tasks })).toMatchObject({ closes: false, why: 'waits', waits: 'running' });
    const twin = thread('th-moss', { watched: { at: iso(3 * DAY), by: 'human' } });
    const shared = fileOf(twin, { ...thread('th-reed'), messages: [{ ...thread('th-reed').messages[0]!, text: 'And the path?', answer: twin.messages[0]!.answer }] });
    expect(completeCloseVerdict(shared.threads[0]!, shared, task(), { now: NOW })).toMatchObject({ closes: false, why: 'waits', waits: 'watched' });
  });

  it('at most COMPLETE_CLOSES_MAX in one pass, the rest on the next; `max` lowers it', () => {
    // Each its own answer: one answer filed under several threads is no plain answer of any (waitsOnHim shared_answer).
    const own = (id: string) => { const t = thread(id); return { ...t, messages: [{ ...t.messages[0]!, answer: { ...t.messages[0]!.answer!, text: `Straw for ${id}.` } }] }; };
    const many = fileOf(...Array.from({ length: COMPLETE_CLOSES_MAX + 10 }, (_, i) => own(`th-${String(i).padStart(3, '0')}`)));
    const first = completeCloseFile(many, task(), { now: NOW });
    expect(first.closed).toHaveLength(COMPLETE_CLOSES_MAX);
    expect(completeCloseFile(first.file, task(), { now: NOW }).closed).toHaveLength(10);
    expect(completeCloseFile(many, task(), { now: NOW, max: 3 }).closed).toHaveLength(3);
    expect(completeCloseFile(many, task(), { now: NOW, max: 0 }).closed).toHaveLength(0);
  });

  it('a node with nothing to close returns its file itself (no write), and another task\'s file is never closed', () => {
    const f = fileOf(thread('th-d', { state: 'working' }));
    expect(completeCloseFile(f, task(), { now: NOW }).file).toBe(f);
    const other = { ...fileOf(thread('th-d')), taskId: 'shed' };
    expect(completeCloseFile(other, task(), { now: NOW }).closed).toEqual([]);
  });

  it('reopened by him, or by his words: never closed again for the same completion; a later completion may close it', () => {
    const closed = completeCloseFile(fileOf(thread('th-e')), task(), { now: NOW }).file;
    // His Reopen.
    const reopened = model.updateThread(closed, 'th-e', { reopen: true }, 'human', iso(-60_000)).thread;
    expect(reopened.closed).toBeUndefined();
    expect(reopened.completeClosed).toBe(DONE_AT);
    const later = NOW + 3 * DAY;
    expect(verdict(reopened, task(), { now: later })).toEqual({ closes: false, why: 'reopened' });
    // His words on it open it the same way (thread-settle.ts reopenSettled): its record stays.
    const byWords = reopenSettled(closed.threads[0]!, iso(-60_000));
    expect(byWords.completeClosed).toBe(DONE_AT);
    expect(verdict(byWords, task(), { now: later })).toEqual({ closes: false, why: 'reopened' });
    // The task reopened and completed again after new work: it may close once more.
    expect(verdict(reopened, task({ completed_at: new Date(NOW + DAY).toISOString() }), { now: later })).toEqual({ closes: true });
  });

  it('a task that is reopened does not reopen its closed threads', () => {
    const closed = completeCloseFile(fileOf(thread('th-f')), task(), { now: NOW }).file;
    expect(completeCloseFile(closed, task({ phase: 'IN_PROGRESS', completed_at: undefined }), { now: NOW }).file.threads[0]!.closed?.settled).toBe('complete');
  });

  it('like every close: Done for a day, then Archived, and kept from every prune while he has not read it', () => {
    setDoneKindRead(() => ({ counts: true, group: true }));
    const c = completeCloseFile(fileOf(thread('th-g')), task(), { now: NOW }).file.threads[0]!;
    expect(threadGroupOf(c, true, NOW)).toBe('finished');
    expect(threadGroupOf(c, true, NOW + ARCHIVE_AFTER_MS - 1)).toBe('finished');
    expect(threadGroupOf(c, true, NOW + ARCHIVE_AFTER_MS)).toBe('archived');
    expect(threadGroupOf(c, true, NOW + 30 * DAY)).toBe('archived');
    // Still unread there: no prune, cap or sweep takes it.
    expect(model.closedKept(c)).toBe(true);
    expect(model.sweepClosed(fileOf(c), iso(-30 * DAY)).dropped).toBe(0);
  });
});
