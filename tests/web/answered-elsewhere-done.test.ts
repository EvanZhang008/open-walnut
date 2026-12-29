/**
 * A message of his that a message in another Request answers is WIP no longer once he is done with that one: "Answered with Request 2" stood
 * under WIP for as long as the card did (2026-12-29: one block of the agent answers two of his messages and asks a question; it is stored
 * once, under the newer one, and names the older in `for`). Garden data.
 */
import { describe, expect, it } from 'vitest';
import type { OrgThread } from '@/api/org-threads';
import { byConversation, requestOf, restOf } from '@/components/org/thread-time-model';
import { requestsOf } from '../../src/core/org/thread-requests';
import { status5Field } from '../../src/core/org/thread-status5-served';
import { normalizeThreads } from '../../src/core/org/threads-model';

type Raw = any;
const NOW = Date.now(), ago = (min: number) => new Date(NOW - min * 60_000).toISOString(), NODE = 'bed-a';
const WHY = 'Larch is cheaper; oak lasts longer.', OPTIONS = [{ id: 'a', label: 'Larch' }, { id: 'b', label: 'Oak' }];
const said = (n: number, more: Raw): Raw => ({ id: `rp-00000000000${n}`, name: `A${n}`, at: ago(20), filedAt: ago(20), kind: 'answer', from: 'answer', placed: true, text: WHY, ...more });
const ask = (acted: Raw) => said(1, { kind: 'ask', from: 'ask', ask: 'Larch or oak?', askId: 'ask-000000000001', options: ['Larch', 'Oak'], choices: OPTIONS, for: [1], ...(acted ? { acted: { at: ago(10), by: 'human', ...acted } } : {}) });
const his = (n: number, min: number, text: string, replies: Raw[]): Raw => ({ id: `tm-00000000000${n}`, at: ago(min), text, via: 'chat', readsNothing: true, req: n, round: 'A', asks: `Title ${n}`, replies });
const card = (replies: Raw[], more: Raw = {}): OrgThread => {
  const t = normalizeThreads({ version: 1, taskId: NODE, threads: [{ id: 'th-000000000001', title: 'Raised bed', by: `task:${NODE}`, state: 'answered', createdAt: ago(300), updatedAt: ago(5),
    messages: [his(1, 100, 'Which wood is best?', []), his(2, 90, 'And what does it cost?', replies)], ...more }] } as never, NODE).threads[0]!;
  return { ...t, ...status5Field(t, NOW) } as unknown as OrgThread;
};
/** Where By conversation lists each of his Requests once nothing in it is for him, by its number. */
const rests = (t: OrgThread, group: 'working' | 'waiting' | 'answered') => Object.fromEntries(byConversation([t], new Set(), NOW, { everyAck: true, once: true, status: true, aside: true, decision: (x) => ({ stored: x, decides: x.state === 'needs' }) })
  .map((c) => [requestOf(c)!.n, c.read || c.his ? restOf(c, group as never) : 'for him']));

const DONE_WITH: Record<string, Raw[]> = {
  'he chose': [ask({ how: 'choice', pick: OPTIONS[0] })], 'he answered it in his own words': [ask({ how: 'reply', ended: true })], 'a plain answer he acknowledged': [said(1, { for: [1], acted: { at: ago(10), how: 'ack', by: 'human' } })],
};
describe.each([['answered', 'answered'], ['working', 'working'], ['pending', 'waiting']] as const)('on a card that is %s', (state, group) => {
  it.each(Object.keys(DONE_WITH))('both of the Requests it answers are done: %s', (how) => {
    const t = card(DONE_WITH[how]!, { state });
    expect(rests(t, group)).toEqual({ 1: 'done', 2: 'done' });
    // The Request the question stands in goes on until what comes of his choice; the one it only answers does not.
    expect(requestsOf(t as never)[0]!.status).toBe('done');
  });
  it('one that nothing answers still says so', () => {
    const { for: _none, ...own } = DONE_WITH['he chose']![0]!;
    expect(rests(card([own], { state }), group)).toEqual({ 1: group === 'waiting' ? 'wait' : 'wip', 2: 'done' });
  });
});
it('while the question waits, both wait with it', () => {
  const t = card([ask(null)], { state: 'needs', ask: 'Larch or oak?', askId: 'ask-000000000001', needsAt: ago(20), options: OPTIONS });
  expect(requestsOf(t as never).map((r) => r.status)).toEqual(['needs', 'needs']);
});
