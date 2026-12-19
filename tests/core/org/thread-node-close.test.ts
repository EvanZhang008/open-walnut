/**
 * A node closes its own finished thread with its reason and no reaction of his (experiment
 * threads_node_closes_finished, src/core/org/thread-node-close.ts), through its one door, thread_update's
 * close with close_why; a reply's card line state="done" is read as before the switch. Refused while it
 * waits on his decision and while a question of his has no answer, for every node alike (any node closes any thread). His
 * unread state stays as it was. With the switch off every close is held to his reaction, as before.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import * as model from '../../../src/core/org/threads-model.js';
import { forgetNodeCloses, setNodeCloses, withNodeCloses, NODE_CLOSE_SWAPS, FINISHED_DOOR } from '../../../src/core/org/thread-node-close.js';
import { closedAsFinished, drawnGroups, groupThreads, setDoneKindRead, threadGroupOf } from '../../../src/core/org/thread-groups.js';
import { planThreadWrites } from '../../../src/core/sessions/status-thread-line.js';
import { THREADS_KEPT_RULE, THREADS_KNOWN_RULE, threadsOneTagRules } from '../../../src/core/org/thread-rules.js';

const T0 = Date.UTC(2026, 11, 10, 9, 0, 0);
const at = (sec: number) => new Date(T0 + sec * 1000).toISOString();
const by = 'task:lead' as const;

/** One answered thread of the node `lead`: his question, the node's answer, its TL;DR, nothing of his since. */
const answered = (extra: Partial<model.OrgThread> = {}): model.ThreadsFile => ({ version: 1, taskId: 'lead', threads: [{
  id: 'th-aaaaaa', title: 'Tomato stakes', state: 'answered', createdAt: at(0), updatedAt: at(60), by, latest: 'Tomato stakes: bamboo canes ordered.',
  messages: [{ id: 'tm-aaaaaa', at: at(0), text: 'Which stakes hold the tall tomatoes?', via: 'chat', answer: { text: 'Bamboo canes, tied every 30 cm; ordered six bundles.', at: at(60) } }],
  ...extra,
}] });

afterEach(() => { forgetNodeCloses(); setDoneKindRead(() => ({ counts: false, group: false })); });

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
    // In Done while that group is drawn (threads_close_settled and threads_done_group).
    setDoneKindRead(() => ({ counts: true, group: true }));
    expect(threadGroupOf(r.thread, true, Date.parse(at(80)))).toBe('finished');
    // An ordinary close of the node still reads Closed.
    expect(threadGroupOf({ ...r.thread, closed: { how: 'acked', at: at(70), by } }, true, Date.parse(at(80)))).toBe('done');
  });

  it('on, the Done group not drawn: the closed card is grouped Closed, never back in For your information', () => {
    setNodeCloses(true);
    const r = model.updateThread(answered(), 'th-aaaaaa', { close: 'acked', close_why: 'The canes arrived and are in the bed.' }, by, at(70));
    for (const sw of [{ counts: false, group: false }, { counts: true, group: false }, { counts: false, group: true }]) {
      setDoneKindRead(() => sw);
      expect(threadGroupOf(r.thread, true, Date.parse(at(80))), JSON.stringify(sw)).toBe('done');
      const groups = drawnGroups(groupThreads([r.thread], Date.parse(at(80))));
      expect(groups.done.map((t) => t.id), JSON.stringify(sw)).toEqual(['th-aaaaaa']);
      expect(groups.read, JSON.stringify(sw)).toEqual([]);
    }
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

  it('on: another node closes the thread as finished by the same rule (any task writes any thread), and his own close is untouched', () => {
    setNodeCloses(true);
    for (const other of ['task:other', 'agent'] as const) {
      const r = model.updateThread(answered(), 'th-aaaaaa', { close: 'acked', close_why: 'Over.' }, other, at(70));
      expect(r.thread.closed).toMatchObject({ how: 'acked', by: other, why: 'Over.' });
    }
    const asked = answered();
    asked.threads[0] = { ...asked.threads[0]!, state: 'needs', ask: 'Which stakes?' };
    expect(() => model.updateThread(asked, 'th-aaaaaa', { close: 'acked', close_why: 'Over.' }, 'task:other', at(70))).toThrow(/waits on his decision/);
    const his = model.updateThread(answered(), 'th-aaaaaa', { close: 'acked' }, 'human', at(70));
    expect(his.thread.closed?.why).toBeUndefined();
  });

  it('a card line done is no finished close: switch on, a done line on a thread he has not reacted to is read as on main', () => {
    const lines = [{ id: 'th-aaaaaa', title: 'Tomato stakes', state: 'done' as const, latest: 'Canes in, all six beds staked', upTo: 'tm-aaaaaa' }];
    const off = planThreadWrites(answered(), lines, []);
    setNodeCloses(true);
    const on = planThreadWrites(answered(), lines, []);
    expect(on).toEqual(off);
    expect(on.writes.every((w) => w.patch.close === undefined && w.patch.close_why === undefined)).toBe(true);
    // Written through the line path, it does not close.
    for (const w of on.writes) expect(model.updateThread(answered(), 'th-aaaaaa', w.patch, by, at(70), undefined, { line: true }).thread.closed).toBeUndefined();
  });

  it('the rules a node reads say it, in no more bytes than the sentences they replace (the card rules: at most 40 more)', () => {
    // 2026-12-11: the card rules were cut to a little over half (1,793 bytes to 1,001 with the card read on,
    // 1,142 off: thread-node-close.ts NODE_CLOSE_SWAPS), so their one sentence says the close in a few more bytes.
    const [card, ...rest] = NODE_CLOSE_SWAPS;
    expect(Buffer.byteLength(card![1])).toBeLessThanOrEqual(Buffer.byteLength(card![0]) + 40);
    for (const [was, now] of rest) expect(Buffer.byteLength(now), was).toBeLessThanOrEqual(Buffer.byteLength(was));
    const text = NODE_CLOSE_SWAPS.map(([was]) => was).join('|');
    expect(withNodeCloses(text, false)).toBe(text);
    const on = withNodeCloses(text, true);
    for (const [, now] of NODE_CLOSE_SWAPS) expect(on).toContain(now);
    // Every form names the one door, and none names the card line as a close.
    for (const [, now] of NODE_CLOSE_SWAPS) expect(now).toContain('close_why');
    for (const [, now] of NODE_CLOSE_SWAPS) expect(now).not.toContain('state="done"');
  });

  it('each sentence it replaces is in the rules a node reads today, so no swap is silently lost', () => {
    const [cardRule, op, kept] = NODE_CLOSE_SWAPS;
    for (const reply of [false, true, 'stream'] as const) {
      const rules = threadsOneTagRules('beside your chat', '', reply);
      expect(rules.split(cardRule![0]), String(reply)).toHaveLength(2);
      expect(withNodeCloses(rules, true)).toContain('close_why');
      expect(Buffer.byteLength(withNodeCloses(rules, true))).toBeLessThanOrEqual(Buffer.byteLength(rules) + 40);
    }
    expect(THREADS_KNOWN_RULE).toContain(op![0]);
    expect(THREADS_KEPT_RULE).toContain(kept![0]);
  });

  describe('a finished close he has not read never vanishes: no prune by age or by the cap', () => {
    const closedAt = at(100);
    const nodeClosed = (i: number, read: boolean): model.OrgThread => ({
      id: `th-${String(i).padStart(6, '0')}`, title: `Bed ${i}`, state: 'answered', createdAt: at(0), updatedAt: closedAt, by,
      closed: { how: 'acked', at: closedAt, by, why: `Bed ${i} is mulched.` },
      messages: [{ id: `tm-${String(i).padStart(6, '0')}`, at: at(0), text: `Mulch bed ${i}?`, via: 'chat', answer: { text: `Bed ${i} mulched with straw.`, at: at(60) }, ...(read ? { readAt: at(90) } : {}) }],
    });
    const ordinary = (i: number): model.OrgThread => ({ ...nodeClosed(i, false), closed: { how: 'acked', at: closedAt, by: 'human' } });
    const ids = (f: model.ThreadsFile) => f.threads.map((t) => t.id);

    it('past its week: the unread one stays, the read one goes', () => {
      const file: model.ThreadsFile = { version: 1, taskId: 'lead', threads: [nodeClosed(1, false), nodeClosed(2, true), ordinary(3)] };
      expect(model.closedKept(file.threads[0]!)).toBe(true);
      expect(model.closedKept(file.threads[1]!)).toBe(false);
      const swept = model.sweepClosed(file, new Date(Date.parse(closedAt) + model.CLOSED_KEEP_MS + 60_000).toISOString());
      expect(ids(swept.file)).toEqual([nodeClosed(1, false).id]);
    });

    it('past the cap of closed threads: the unread one stays, the read one goes', () => {
      const newer = Array.from({ length: model.CLOSED_KEPT }, (_, i) => ({ ...ordinary(10 + i), closed: { how: 'acked' as const, at: at(200 + i), by: 'human' as const } }));
      const file: model.ThreadsFile = { version: 1, taskId: 'lead', threads: [nodeClosed(1, false), nodeClosed(2, true), ...newer] };
      const swept = model.sweepClosed(file, at(500));
      expect(ids(swept.file)).toContain(nodeClosed(1, false).id);
      expect(ids(swept.file)).not.toContain(nodeClosed(2, true).id);
      expect(swept.dropped).toBe(1);
    });
  });

  it('one reading of the switch on one write: the store\'s reading wins over the cache, both ways', () => {
    setNodeCloses(true);
    expect(() => model.updateThread(answered(), 'th-aaaaaa', { close: 'acked', close_why: 'The canes are in.' }, by, at(70), undefined, { nodeCloses: false })).toThrow(/has not written/);
    setNodeCloses(false);
    expect(model.updateThread(answered(), 'th-aaaaaa', { close: 'acked', close_why: 'The canes are in.' }, by, at(70), undefined, { nodeCloses: true }).thread.closed?.why).toBe('The canes are in.');
    // patchThread reads it once and hands that reading on.
    const store = readFileSync(join(__dirname, '../../../src/core/org/threads-store.ts'), 'utf8');
    expect(store.match(/nodeClosesOn\(\)/g)).toHaveLength(1);
    expect(store).toMatch(/const closesOn = finishedClose \? await \(await import\('\.\/thread-node-close\.js'\)\)\.nodeClosesOn\(\) : undefined;/);
    expect(store).toMatch(/nodeCloses: closesOn/);
  });
});
