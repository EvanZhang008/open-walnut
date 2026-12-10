/**
 * A node closes its own finished thread with its reason and no reaction of his (experiment
 * threads_node_closes_finished, src/core/org/thread-node-close.ts), through thread_update's close
 * (close_why) and through a reply's card line state="done" (its latest the reason). Refused while it
 * waits on his decision, while a question of his has no answer, and for another node's thread. His
 * unread state stays as it was. With the switch off every close is held to his reaction, as before.
 */
import { afterEach, describe, expect, it } from 'vitest';
import * as model from '../../../src/core/org/threads-model.js';
import { forgetNodeCloses, setNodeCloses, withNodeCloses, NODE_CLOSE_SWAPS, FINISHED_DOOR } from '../../../src/core/org/thread-node-close.js';
import { closedAsFinished, threadGroupOf } from '../../../src/core/org/thread-groups.js';
import { planThreadWrites } from '../../../src/core/sessions/status-thread-line.js';
import { THREADS_KEPT_RULE, THREADS_KNOWN_RULE, threadsOneTagRules } from '../../../src/core/org/thread-rules.js';

const T0 = Date.UTC(2026, 11, 10, 9, 0, 0);
const at = (sec: number) => new Date(T0 + sec * 1000).toISOString();
const by = 'task:lead' as const;

/** One answered thread of the node `lead`: his question, the node's answer, nothing of his since. */
const answered = (extra: Partial<model.OrgThread> = {}): model.ThreadsFile => ({ version: 1, taskId: 'lead', threads: [{
  id: 'th-aaaaaa', title: 'Tomato stakes', state: 'answered', createdAt: at(0), updatedAt: at(60), by,
  messages: [{ id: 'tm-aaaaaa', at: at(0), text: 'Which stakes hold the tall tomatoes?', via: 'chat', answer: { text: 'Bamboo canes, tied every 30 cm; ordered six bundles.', at: at(60) } }],
  ...extra,
}] });

afterEach(() => forgetNodeCloses());

describe('a node closes its finished thread (threads_node_closes_finished)', () => {
  it('off: a close before his reaction is refused, close_why or not, as before', () => {
    expect(() => model.updateThread(answered(), 'th-aaaaaa', { close: 'acked' }, by, at(70))).toThrow(/has not written/);
    expect(() => model.updateThread(answered(), 'th-aaaaaa', { close: 'acked', close_why: 'The canes arrived and are in.' }, by, at(70))).toThrow(/has not written/);
    try { model.updateThread(answered(), 'th-aaaaaa', { close: 'acked' }, by, at(70)); } catch (e) { expect(String((e as Error).message)).not.toContain('close_why'); }
  });

  it('on: closes with its reason, his unread state untouched, and it is drawn in Done', () => {
    setNodeCloses(true);
    const before = answered();
    const r = model.updateThread(before, 'th-aaaaaa', { close: 'acked', close_why: 'The canes arrived and are in the bed.' }, by, at(70));
    expect(r.thread.closed).toEqual({ how: 'acked', at: at(70), by, why: 'The canes arrived and are in the bed.' });
    // Nothing of his marked: no known mark, no read time, no reaction.
    expect(r.thread.known).toBeUndefined();
    expect(r.thread.reactedAt).toBeUndefined();
    expect(r.thread.messages).toEqual(before.threads[0]!.messages);
    expect(closedAsFinished(r.thread)).toBe(true);
    expect(threadGroupOf(r.thread, true, Date.parse(at(80)))).toBe('finished');
    // An ordinary close of the node still reads Closed.
    expect(threadGroupOf({ ...r.thread, closed: { how: 'acked', at: at(70), by } }, true, Date.parse(at(80)))).toBe('done');
  });

  it('on: a close with no reason is refused and names close_why; an empty reason too', () => {
    setNodeCloses(true);
    expect(() => model.updateThread(answered(), 'th-aaaaaa', { close: 'acked' }, by, at(70))).toThrow(FINISHED_DOOR);
    expect(() => model.updateThread(answered(), 'th-aaaaaa', { close: 'acked', close_why: '   ' }, by, at(70))).toThrow(/close_why is empty/);
    expect(() => model.updateThread(answered(), 'th-aaaaaa', { close_why: 'over' }, by, at(70))).toThrow(/close_why goes with close/);
  });

  it('on: refused while it waits on his decision', () => {
    setNodeCloses(true);
    const needs = answered({ state: 'needs', options: [{ id: 'o1', label: 'Bamboo' }, { id: 'o2', label: 'Steel' }] });
    expect(() => model.updateThread(needs, 'th-aaaaaa', { close: 'dropped', close_why: 'No longer needed.' }, by, at(70))).toThrow(/waits on his decision/);
    expect(() => model.updateThread(answered({ state: 'needs' }), 'th-aaaaaa', { close: 'acked', close_why: 'Done.' }, by, at(70))).toThrow(/waits on his decision/);
  });

  it('on: refused while a question of his has no answer, or only holding words', () => {
    setNodeCloses(true);
    const open = model.fileMessage(answered(), { threadId: 'th-aaaaaa', text: 'And how deep do the canes go?', via: 'follow-up', at: at(65), messageId: 'tm-bbbbbb' }).file;
    expect(() => model.updateThread(open, 'th-aaaaaa', { close: 'acked', close_why: 'The canes are in.' }, by, at(70))).toThrow(/no answer yet/);
    const held = answered({ messages: [{ id: 'tm-aaaaaa', at: at(0), text: 'Which stakes hold the tall tomatoes?', via: 'chat', answer: { text: 'On it.', at: at(5), interim: true } }] });
    expect(() => model.updateThread(held, 'th-aaaaaa', { close: 'acked', close_why: 'The canes are in.' }, by, at(70))).toThrow(/no answer yet/);
  });

  it('on: refused for another node\'s thread (a lead on its task below), and his own close is untouched', () => {
    setNodeCloses(true);
    expect(() => model.updateThread(answered(), 'th-aaaaaa', { close: 'acked', close_why: 'Over.' }, 'task:other', at(70))).toThrow(/only that node closes it/);
    expect(() => model.updateThread(answered(), 'th-aaaaaa', { close: 'acked', close_why: 'Over.' }, 'agent', at(70))).toThrow(/only that node closes it/);
    const his = model.updateThread(answered(), 'th-aaaaaa', { close: 'acked' }, 'human', at(70));
    expect(his.thread.closed?.why).toBeUndefined();
  });

  it('the line door: a done line with latest closes it as finished; off, it is answered as before', () => {
    const lines = [{ id: 'th-aaaaaa', title: 'Tomato stakes', state: 'done' as const, latest: 'Canes in, all six beds staked', upTo: 'tm-aaaaaa' }];
    const off = planThreadWrites(answered(), lines, []);
    expect(off.writes[0]?.patch.close).toBeUndefined();
    setNodeCloses(true);
    const on = planThreadWrites(answered(), lines, []);
    expect(on.writes[0]?.patch).toMatchObject({ close: 'acked', close_why: 'Canes in, all six beds staked' });
    // Written through the line path, it closes with its reason; a question of his still open refuses it and the fallback writes answered.
    const done = model.updateThread(answered(), 'th-aaaaaa', on.writes[0]!.patch, by, at(70), undefined, { line: true });
    expect(done.thread.closed?.why).toBe('Canes in, all six beds staked');
    // No latest: not the finished close (today's done).
    const bare = planThreadWrites(answered(), [{ ...lines[0]!, latest: undefined }], []);
    expect(bare.writes[0]?.patch.close_why).toBeUndefined();
  });

  it('the rules a node reads say it, in no more bytes than the sentences they replace', () => {
    for (const [was, now] of NODE_CLOSE_SWAPS) expect(Buffer.byteLength(now), was).toBeLessThanOrEqual(Buffer.byteLength(was));
    const text = NODE_CLOSE_SWAPS.map(([was]) => was).join('|');
    expect(withNodeCloses(text, false, true)).toBe(text);
    const on = withNodeCloses(text, true, true);
    for (const [, now] of NODE_CLOSE_SWAPS) expect(on).toContain(now);
    // The card line form only where the reply is the card (it carries latest).
    expect(withNodeCloses(text, true, false)).toContain(NODE_CLOSE_SWAPS[0]![0]);
  });

  it('each sentence it replaces is in the rules a node reads today, so no swap is silently lost', () => {
    const [card, op, kept] = NODE_CLOSE_SWAPS;
    for (const reply of [true, 'stream'] as const) {
      const rules = threadsOneTagRules('beside your chat', '', reply);
      expect(rules).toContain(card![0]);
      expect(Buffer.byteLength(withNodeCloses(rules, true, true))).toBeLessThanOrEqual(Buffer.byteLength(rules));
    }
    expect(THREADS_KNOWN_RULE).toContain(op![0]);
    expect(THREADS_KEPT_RULE).toContain(kept![0]);
  });
});
