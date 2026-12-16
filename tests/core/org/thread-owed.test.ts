/**
 * The read and the close agree on what a thread still owes him (src/core/org/thread-owed.ts).
 * 2026-12-16: a node told to close what is over was refused on old cards with "his question has no
 * answer yet" and "waits on his decision", while thread_get read each as state answered with 0
 * unanswered. Each shape here was read one way by the read (thread_list's `unanswered`, thread_get's
 * state) and the other way by the close; now both ask one rule, and a refusal names the message
 * (tm-...), why it counts, and the call that answers it.
 */
import { afterEach, describe, expect, it } from 'vitest';
import * as model from '../../../src/core/org/threads-model.js';
import { finishedCloseRefusal, forgetNodeCloses, setNodeCloses } from '../../../src/core/org/thread-node-close.js';
import { threadRow } from '../../../src/ops/org-answer-shapes.js';
import { owedQuestions, questionRefusal, decisionRefusal } from '../../../src/core/org/thread-owed.js';

const T0 = Date.UTC(2026, 11, 9, 9, 0, 0);
const at = (sec: number) => new Date(T0 + sec * 1000).toISOString();
const by = 'task:lead' as const;
const RESULT = 'Sow the peas in March, two rows 40 cm apart; the netting is up.';

/** One thread of node `lead`, state answered, its summary written by the node at `replyAt`. */
const thread = (messages: model.ThreadMessage[], extra: Partial<model.OrgThread> = {}): model.OrgThread => ({
  id: 'th-0c0c0c0c0c01', title: 'Pea rows', state: 'answered', createdAt: at(0), updatedAt: at(300), by,
  messages, reply: RESULT, replyAt: at(300), reply_by: by, ...extra,
} as model.OrgThread);
const file = (t: model.OrgThread): model.ThreadsFile => ({ version: 1, taskId: 'lead', threads: [t] });
const his = (id: string, sec: number, text: string, answer?: Partial<model.ThreadAnswer>): model.ThreadMessage =>
  ({ id, at: at(sec), text, via: 'chat', ...(answer ? { answer: { at: at(sec + 20), text: RESULT, ...answer } } : {}) } as model.ThreadMessage);

/** What the read says (thread_list's row) and what the finished close says, side by side. */
const both = (t: model.OrgThread) => ({ read: { state: threadRow(t).state, unanswered: threadRow(t).unanswered }, refused: finishedCloseRefusal(file(t), t, by)?.code ?? null });

afterEach(() => { forgetNodeCloses(); });

describe('the shapes the read called answered and the close refused', () => {
  it('holding words under an older question, the node answered the thread past them: answered, and it closes', () => {
    const t = thread([
      his('tm-0c0c0c000001', 0, 'When do the peas go in?', { interim: true, text: 'Checking the frost dates now.', at: at(10) }),
      his('tm-0c0c0c000002', 60, 'How far apart are the rows?', {}),
    ]);
    expect(owedQuestions(t)).toEqual([]);
    expect(both(t)).toEqual({ read: { state: 'answered', unanswered: 0 }, refused: null });
  });

  it('a decision a task once asked, the thread no longer in needs: not his decision, and it closes', () => {
    const t = thread([his('tm-0c0c0c000003', 0, 'Netting or canes for the peas?', {})], { askOwner: { task: 'task-canes', at: at(30), ask: 'Netting or canes?' } } as Partial<model.OrgThread>);
    expect(decisionRefusal(t, 'closed')).toBeNull();
    expect(both(t)).toEqual({ read: { state: 'answered', unanswered: 0 }, refused: null });
  });

  it('a question sent while a turn ran, its answer filed under the one before it: the read counts it, the refusal names it', () => {
    // His second question at 30 s; the turn's answer to the first filed at 60 s; the summary from before both.
    const t = thread([
      his('tm-0c0c0c000004', 0, 'Which pea variety climbs best?', { at: at(60) }),
      his('tm-0c0c0c000005', 30, 'And will they need watering daily?'),
    ], { replyAt: at(-60) });
    expect(owedQuestions(t)).toEqual([{ id: 'tm-0c0c0c000005', why: 'none', text: 'And will they need watering daily?' }]);
    expect(both(t)).toEqual({ read: { state: 'answered', unanswered: 1 }, refused: 'no_answer' });
    const r = questionRefusal(t, 'closed')!;
    expect(r.message).toContain('tm-0c0c0c000005');
    expect(r.message).toContain('thread_update {"id":"th-0c0c0c0c0c01","reply":"<its answer>","state":"answered"}');
  });
});

describe('the one rule still refuses what is really owed or his', () => {
  it('holding words with nothing of the node after them: owed, read and refused alike, the refusal naming the message', () => {
    const t = thread([his('tm-0c0c0c000006', 0, 'Is the compost ready to spread?', { interim: true, text: 'Looking at the heap now.', at: at(10) })], { replyAt: at(-60) });
    expect(both(t)).toEqual({ read: { state: 'answered', unanswered: 1 }, refused: 'no_answer' });
    expect(finishedCloseRefusal(file(t), t, by)!.message).toMatch(/tm-0c0c0c000006 .*only your holding words/);
  });

  it('a question with nothing after it: owed; a plain thanks asks nothing', () => {
    const asked = thread([his('tm-0c0c0c000007', 0, 'Should the beans go in now?')], { reply: undefined, replyAt: undefined });
    expect(both(asked).refused).toBe('no_answer');
    expect(threadRow(asked).unanswered).toBe(1);
    const thanked = thread([his('tm-0c0c0c000008', 0, 'Where do the peas go?', {}), his('tm-0c0c0c000009', 400, 'ok, thanks')]);
    expect(both(thanked)).toEqual({ read: { state: 'answered', unanswered: 0 }, refused: null });
  });

  it('in needs it waits on his decision, read as needs too', () => {
    const t = thread([his('tm-0c0c0c00000a', 0, 'Pot or bed for the mint?', {})], { state: 'needs', options: [{ id: 'o1', label: 'Pot' }, { id: 'o2', label: 'Bed' }] } as Partial<model.OrgThread>);
    expect(both(t)).toEqual({ read: { state: 'needs', unanswered: 0 }, refused: 'not_reacted' });
    expect(finishedCloseRefusal(file(t), t, by)!.message).toContain('waits on his decision');
  });

  it('through updateThread: the close of each answered shape goes through, and the owed one stays open until answered', () => {
    setNodeCloses(true);
    const queued = thread([
      his('tm-0c0c0c00000b', 0, 'Which pea variety climbs best?', { at: at(60) }),
      his('tm-0c0c0c00000c', 30, 'And will they need watering daily?'),
    ], { replyAt: at(-60) });
    expect(() => model.updateThread(file(queued), queued.id, { close: 'acked', close_why: 'Sown and netted.' }, by, at(500))).toThrow(/tm-0c0c0c00000c/);
    // The call the refusal names: a summary after his question is its answer.
    const answered = model.updateThread(file(queued), queued.id, { reply: 'Water every other day until they flower; sown and netted.', state: 'answered' }, by, at(510)).file;
    expect(threadRow(answered.threads[0]!).unanswered).toBe(0);
    const closed = model.updateThread(answered, queued.id, { close: 'acked', close_why: 'Sown and netted.' }, by, at(520));
    expect(closed.thread.closed).toMatchObject({ how: 'acked', why: 'Sown and netted.' });
  });
});

describe('the refusal is short', () => {
  it('names the message, why, and the call in a few hundred bytes', () => {
    const t = thread([his('tm-0c0c0c00000d', 0, 'x'.repeat(500))], { reply: undefined, replyAt: undefined });
    const q = Buffer.byteLength(questionRefusal(t, 'closed')!.message);
    const d = Buffer.byteLength(decisionRefusal({ ...t, state: 'needs' }, 'closed')!.message);
    expect(q).toBeLessThanOrEqual(300);
    expect(d).toBeLessThanOrEqual(300);
  });
});
