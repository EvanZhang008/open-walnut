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
import { status5Of } from '../../../src/core/org/thread-status5.js';
import { owedQuestions, questionRefusal, decisionRefusal, OWED_REFUSAL_MAX_BYTES } from '../../../src/core/org/thread-owed.js';

const T0 = Date.UTC(2026, 11, 9, 9, 0, 0);
const at = (sec: number) => new Date(T0 + sec * 1000).toISOString();
const by = 'task:lead' as const;
const RESULT = 'Sow the peas in March, two rows 40 cm apart; the netting is up.';

/** One thread of node `lead`, state answered, its summary written by the node at `replyAt`, with a TL;DR of its own. */
const thread = (messages: model.ThreadMessage[], extra: Partial<model.OrgThread> = {}): model.OrgThread => ({
  id: 'th-0c0c0c0c0c01', title: 'Pea rows', state: 'answered', createdAt: at(0), updatedAt: at(300), by,
  messages, reply: RESULT, replyAt: at(300), reply_by: by, latest: 'Pea rows: sown and netted.', ...extra,
} as model.OrgThread);
const file = (t: model.OrgThread): model.ThreadsFile => ({ version: 1, taskId: 'lead', threads: [t] });
const his = (id: string, sec: number, text: string, answer?: Partial<model.ThreadAnswer>): model.ThreadMessage =>
  ({ id, at: at(sec), text, via: 'chat', ...(answer ? { answer: { at: at(sec + 20), text: RESULT, ...answer } } : {}) } as model.ThreadMessage);

/** What the read says (thread_list's row) and what the finished close says, side by side. */
const both = (t: model.OrgThread) => ({ read: { state: threadRow(t).state, unanswered: threadRow(t).unanswered }, refused: finishedCloseRefusal(t)?.code ?? null });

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
    expect(r.message).toContain('thread_update {"id":"th-0c0c0c0c0c01","reply":"<its answer>","state":"done"}');
  });
});

describe('a card whose status says nobody waits closes, whatever the old answer fields still say', () => {
  // 2026-12-26: his message kept the first holding words in `answer`, its one reply record was the answer he had read, and the messages around it were answered after.
  const DONE = 'The netting holds; the pegs are in every two metres.';
  const read = (how: string) => ({ id: 'rp-0c0c0c000021', name: 'A1', at: at(40), filedAt: at(40), kind: 'answer', from: 'answer', text: DONE, acted: { at: at(90), how } });
  const live = (replies: unknown[], state = 'answered') => thread([
    { ...his('tm-0c0c0c000021', 0, 'Is the netting up?', { interim: true, part: true, text: 'Looking at the netting now.', at: at(10) }), req: 1, n: 1, round: 'A', ...(replies.length ? { replies } : {}) } as model.ThreadMessage,
  ], { state, reply: DONE, replyAt: at(-60), tno: 1, nextN: 5 } as Partial<model.OrgThread>);

  it.each(['done', 'legacy', 'ack'])('its reply record is an answer he has read (%s): 0 unanswered, and it closes', (how) => {
    for (const state of ['answered', 'working', 'pending']) {
      const t = live([read(how)], state);
      expect(status5Of(t as never, Date.parse(at(900))).unanswered, state).toBeUndefined();
      expect([threadRow(t).unanswered, finishedCloseRefusal(t)], state).toEqual([0, null]);
      setNodeCloses(true);
      expect(model.updateThread(file(t), t.id, { close: 'acked', close_why: 'The netting is up.' }, by, at(900)).thread.closed, state).toMatchObject({ how: 'acked' });
    }
  });

  it('the same with no reply record: his status says he waits, and the close is refused', () => {
    const t = live([]);
    expect(status5Of(t as never, Date.parse(at(900))).unanswered).toEqual(['tm-0c0c0c000021']);
    expect(both(t)).toEqual({ read: { state: 'answered', unanswered: 1 }, refused: 'no_answer' });
    setNodeCloses(true);
    expect(() => model.updateThread(file(t), t.id, { close: 'acked', close_why: 'The netting is up.' }, by, at(900))).toThrow(/tm-0c0c0c000021 .*only your holding words/);
  });
});

describe('a question handed to a task waits for that task\'s result, whatever was answered after it', () => {
  // 2026-12-26: closed over it, the card left his list, and the result came to a card he no longer saw.
  const reply = (n: number, sec: number, more: object = {}) => ({ id: `rp-0c0c0c00003${n}`, name: `${n === 1 ? 'A' : 'B'}1`, at: at(sec), filedAt: at(sec), kind: 'answer', from: 'answer', text: RESULT, ...more });
  const handed = (hold: Partial<model.ThreadAnswer>, under: object = {}) => {
    const words = { text: 'With the seed task, it is counting the packets.', at: at(20), part: true, interim: true, handedTo: ['task-seeds'], ...hold } as const;
    return thread([
      { ...his('tm-0c0c0c000031', 0, 'How many seeds are left?', words), req: 1, n: 1, round: 'A', replies: [reply(1, 20, { kind: 'update', text: words.text, told: true, acted: { at: at(20), how: 'told' }, ...under })] } as model.ThreadMessage,
      { ...his('tm-0c0c0c000032', 60, 'And where is the netting?'), req: 2, n: 2, round: 'B', replies: [reply(2, 80, { acted: { at: at(90), how: 'ack' } })] } as model.ThreadMessage,
    ], { tno: 1, nextN: 5, reply: RESULT, replyAt: at(80) } as Partial<model.OrgThread>);
  };

  it('no result yet: his status names it as with others, and the node\'s close is refused', () => {
    // Also when he acknowledged those words: he has heard where it is, not what came of it.
    for (const t of [handed({}), handed({ handedAsks: ['rq-0c0c0c000031'] }), handed({}, { acted: { at: at(95), how: 'ack' } })]) {
      const s = status5Of(t as never, Date.parse(at(900)));
      expect([s.unanswered, s.boxes['tm-0c0c0c000031']]).toEqual([['tm-0c0c0c000031'], 'wait']);
      expect(both(t).refused).toBe('no_answer');
      setNodeCloses(true);
      expect(() => model.updateThread(file(t), t.id, { close: 'acked', close_why: 'All answered.' }, by, at(900))).toThrow(/tm-0c0c0c000031/);
    }
  });

  it('an answer that came to it by another door ends the wait, though its old field still names the task', () => {
    const t = handed({});
    (t.messages[0] as { replies: unknown[] }).replies.push(reply(1, 100, { id: 'rp-0c0c0c000033', name: 'A2', acted: { at: at(110), how: 'ack' } }));
    expect([status5Of(t as never, Date.parse(at(900))).unanswered, both(t).refused]).toEqual([undefined, null]);
  });

  it('the task is done: the node\'s answer after that stands for it, its answer from before does not', () => {
    const owed = (settled: number) => status5Of(handed({ handedAsks: ['rq-0c0c0c000031'], handedSettledAt: at(settled) }) as never, Date.parse(at(900))).unanswered;
    expect(owed(70)).toBeUndefined();
    expect(owed(400)).toEqual(['tm-0c0c0c000031']);
  });
});

describe('the one rule still refuses what is really owed or his', () => {
  it('holding words with nothing of the node after them: owed, read and refused alike, the refusal naming the message', () => {
    const t = thread([his('tm-0c0c0c000006', 0, 'Is the compost ready to spread?', { interim: true, text: 'Looking at the heap now.', at: at(10) })], { replyAt: at(-60) });
    expect(both(t)).toEqual({ read: { state: 'answered', unanswered: 1 }, refused: 'no_answer' });
    expect(finishedCloseRefusal(t)!.message).toMatch(/tm-0c0c0c000006 .*only your holding words/);
  });

  it('a question with nothing after it: owed; a thanks asks an answer as any words, unless the agent marked it as asking nothing', () => {
    const asked = thread([his('tm-0c0c0c000007', 0, 'Should the beans go in now?')], { reply: undefined, replyAt: undefined });
    expect(both(asked).refused).toBe('no_answer');
    expect(threadRow(asked).unanswered).toBe(1);
    const thanked = thread([his('tm-0c0c0c000008', 0, 'Where do the peas go?', {}), his('tm-0c0c0c000009', 400, 'ok, thanks')]);
    expect(both(thanked)).toEqual({ read: { state: 'answered', unanswered: 1 }, refused: 'no_answer' });
    const marked = thread([his('tm-0c0c0c000008', 0, 'Where do the peas go?', {}), { ...his('tm-0c0c0c000009', 400, 'ok, thanks'), asksNothing: { by: 'task:node-1', at: at(410) } }]);
    expect(both(marked)).toEqual({ read: { state: 'answered', unanswered: 0 }, refused: null });
  });

  it('in needs it waits on his decision, read as needs too', () => {
    const t = thread([his('tm-0c0c0c00000a', 0, 'Pot or bed for the mint?', {})], { state: 'needs', options: [{ id: 'o1', label: 'Pot' }, { id: 'o2', label: 'Bed' }] } as Partial<model.OrgThread>);
    expect(both(t)).toEqual({ read: { state: 'needs', unanswered: 0 }, refused: 'not_reacted' });
    expect(finishedCloseRefusal(t)!.message).toContain('waits on his decision');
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

describe('a decision letter or Board choice: his decision only while it holds him in needs', () => {
  // settleHeldThread: a letter he had answered for him leaves the thread open, answered, its mark done.
  const settled = (extra: Partial<model.OrgThread>) => thread([his('tm-0c0c0c00000e', 0, 'Mulch or bark?', {})], extra);
  it('an ended letter or choice on an answered thread closes', () => {
    for (const extra of [{ letter: { done: true } }, { choice: { done: true } }, { letter: {} }] as Partial<model.OrgThread>[]) {
      const t = settled(extra);
      expect(both(t), JSON.stringify(extra)).toEqual({ read: { state: 'answered', unanswered: 0 }, refused: null });
    }
  });

  it('a live letter in needs is refused, naming the letter, and offers no state write over it', () => {
    const t = settled({ state: 'needs', letter: {} } as Partial<model.OrgThread>);
    const r = finishedCloseRefusal(t)!;
    expect(r.code).toBe('not_reacted');
    expect(r.message).toContain('waits on his decision (its decision letter)');
    expect(r.message).not.toContain('"state":"answered"');
    expect(decisionRefusal({ ...t, state: 'needs', letter: undefined }, 'closed')!.message).toContain('(state needs)');
  });
});

describe('the refusal is short and can be followed', () => {
  it('names the message, why, and the call within the byte cap, whatever script his words are in', () => {
    const long = ['x'.repeat(500), '\u4f60\u597d'.repeat(200), '\ud83c\udf31'.repeat(200)];
    for (const text of long) {
      // The longest ids Walnut writes: a held item's thread id (24 hex), a message id of the same length.
      const t = { ...thread([his(`tm-${'0'.repeat(24)}`, 0, text)], { reply: undefined, replyAt: undefined }), id: `th-${'c'.repeat(24)}` };
      const q = questionRefusal(t, 'closed')!.message;
      expect(Buffer.byteLength(q), q).toBeLessThanOrEqual(OWED_REFUSAL_MAX_BYTES);
      expect(q).toContain(`tm-${'0'.repeat(24)}`);
      expect(q, 'never half of a character').not.toMatch(/[\ud800-\udbff](?![\udc00-\udfff])/);
      expect(q, 'no lone surrogate escaped by the quote').not.toMatch(/\\ud[89ab][0-9a-f]{2}/);
    }
    const d = Buffer.byteLength(decisionRefusal({ ...thread([]), id: `th-${'c'.repeat(24)}`, state: 'needs' }, 'closed')!.message);
    expect(d).toBeLessThanOrEqual(OWED_REFUSAL_MAX_BYTES);
  });

  it('his words close it, as the refusal says, with close_why or without', () => {
    setNodeCloses(true);
    const t = thread([his('tm-0c0c0c00000f', 0, 'Can the old bean poles go? close this one please')], { reply: undefined, replyAt: undefined });
    const first = () => model.updateThread(file(t), t.id, { close: 'acked', close_why: 'Poles cleared.' }, by, at(500));
    expect(first).toThrow(/close on his words \(user_words\)/);
    for (const why of [{}, { close_why: 'Poles cleared.' }]) {
      const closed = model.updateThread(file(t), t.id, { close: 'acked', user_words: 'close this one please', ...why }, by, at(500));
      expect(closed.thread.closed).toMatchObject({ how: 'acked', onHisWord: true });
    }
    expect(() => model.updateThread(file(t), t.id, { close: 'acked', user_words: 'words he never wrote' }, by, at(500))).toThrow(/tm-0c0c0c00000f/);
  });
});
