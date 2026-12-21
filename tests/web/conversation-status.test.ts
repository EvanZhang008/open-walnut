/**
 * Each conversation's own status and the thread's status from them (experiment
 * threads_conversation_status, web/src/components/org/conversation-status.ts). Invented garden data.
 *
 * Fails when a RequestStatus has no place in the one table (word, tone, dot), when the thread's status
 * is not the most urgent of its conversations for any combination, when a linked task still working
 * changes a thread whose conversations are all Done, when a thread with no request data gets a status
 * of its own (it must keep today's word). A box draws no state word (tests/web/card-message-rows.test.ts).
 * With the server's five-status served (`status5`, src/core/org/thread-status5.ts), fails when the head
 * does not read it, says another word than his design's, or a thread served without it does not read
 * today's rule.
 */
import { describe, expect, it } from 'vitest';
import { REQUEST_STATUSES, type RequestStatus, type ThreadReply } from '../../src/core/org/thread-requests';
import { conversationsOf, headBadgeOf, mostUrgentOf, STATUS_LOOK, threadStatusOf, URGENCY } from '../../web/src/components/org/conversation-status';
import { STATUS5_WORDS, THREAD_STATUSES5, type ThreadStatus5 } from '../../src/core/org/thread-status5';
import type { OrgThread } from '../../web/src/api/org-threads';

const NOW = Date.parse('2026-12-15T12:00:00Z');
const at = (minAgo: number) => new Date(NOW - minAgo * 60_000).toISOString();
const reply = (name: string, minAgo: number, kind: ThreadReply['kind'], text: string, more: Partial<ThreadReply> = {}): ThreadReply =>
  ({ name, at: at(minAgo), filedAt: at(minAgo), kind, text, from: 'answer', ...more });
type Msg = OrgThread['messages'][number] & { req?: number; round?: string; replies?: ThreadReply[] };
const msg = (id: string, minAgo: number, text: string, more: Partial<Msg> = {}): Msg => ({ id, at: at(minAgo), text, via: 'chat', ...more });
const thread = (id: string, msgs: Msg[], more: Record<string, unknown> = {}): OrgThread =>
  ({ id, title: `Thread ${id}`, state: 'answered', messages: msgs, createdAt: at(600), updatedAt: at(1), ...more }) as OrgThread;
const read = { acted: { at: at(1), how: 'ack' as const } };

describe('the one table', () => {
  it('places every status: a word, a tone and a dot', () => {
    for (const s of [...REQUEST_STATUSES, ...THREAD_STATUSES5]) {
      const look = STATUS_LOOK[s];
      expect(look, `${s} has no place in STATUS_LOOK`).toBeDefined();
      expect(look.word.trim(), `${s} word`).not.toBe('');
      expect(look.tone, `${s} tone`).toBeTruthy();
      expect(look.dot, `${s} dot`).toBeTruthy();
    }
    expect(Object.keys(STATUS_LOOK).sort()).toEqual([...new Set([...REQUEST_STATUSES, ...THREAD_STATUSES5])].sort());
    expect([...URGENCY].sort(), 'every status has an urgency').toEqual([...REQUEST_STATUSES].sort());
  });

  it('reads the words he knows, red only for Needs you', () => {
    expect(REQUEST_STATUSES.map((s) => STATUS_LOOK[s].word)).toEqual(['Needs you', 'For your information', 'In progress', 'Done']);
    expect(REQUEST_STATUSES.filter((s) => STATUS_LOOK[s].tone === 'error')).toEqual(['needs']);
  });

  it('reads his design\'s five words for the served status, red only for Need you to decide, Done said one way', () => {
    expect(THREAD_STATUSES5.map((s) => STATUS_LOOK[s].word)).toEqual(['Need you to decide', 'Need you to read', 'WIP', 'Wait', 'Done']);
    expect(THREAD_STATUSES5.map((s) => STATUS_LOOK[s].word)).toEqual(THREAD_STATUSES5.map((s) => STATUS5_WORDS[s]));
    expect(THREAD_STATUSES5.filter((s) => STATUS_LOOK[s].tone === 'error')).toEqual(['decide']);
  });
});

describe('the thread status from its conversations', () => {
  it('is the most urgent one, for every combination', () => {
    const order: RequestStatus[] = ['needs', 'fyi', 'working', 'done'];
    expect(mostUrgentOf([])).toBeNull();
    expect(threadStatusOf({}, [])).toBeNull();
    for (let mask = 1; mask < 1 << order.length; mask++) {
      const set = order.filter((_, i) => mask & (1 << i));
      const want = order.find((s) => set.includes(s));
      expect(mostUrgentOf(set), set.join('+')).toBe(want);
      expect(mostUrgentOf([...set].reverse()), `${set.join('+')} in any order`).toBe(want);
      expect(threadStatusOf({}, set), `${set.join('+')} served without status5`).toBe(want);
    }
  });

  it('reads the served five-status over today\'s rule, for every one of the five; an unknown served word falls back', () => {
    for (const s of THREAD_STATUSES5) expect(threadStatusOf({ status5: { thread: s, messages: {} } }, ['needs'])).toBe(s);
    expect(threadStatusOf({ status5: { thread: 'later' as ThreadStatus5, messages: {} } }, ['fyi'])).toBe('fyi');
  });

  it('a thread with no request data reads the served status first: its head says it (review r1, 6)', () => {
    const old = thread('th-old2', [msg('tm-1', 300, 'Water the lilies?', { answer: { text: 'Watered.', at: at(200) } } as Partial<Msg>)], { status5: { thread: 'read', messages: { 'tm-1': 'acknowledged' } } });
    const c = conversationsOf(old)!;
    expect(c).toEqual({ requests: [], status: 'read' });
    expect(headBadgeOf({ group: 'read', label: 'Done', dot: 'x' }, c)).toEqual({ group: 'read', label: 'Need you to read', dot: STATUS_LOOK.read.dot });
  });

  it('the head says the served status (a box says none: card-message-rows.test.ts)', () => {
    const t = thread('th-pond', [
      msg('tm-1', 60, 'Is the pond pump on?', { req: 4, round: 'A', replies: [reply('A1', 50, 'answer', 'It runs, the water is clear.')] }),
    ], { state: 'answered', tno: 7, status5: { thread: 'wait', messages: { 'tm-1': 'acknowledged' } } });
    const c = conversationsOf(t)!;
    expect(c.status).toBe('wait');
    expect(headBadgeOf({ group: 'read', label: 'Done', dot: 'x' }, c)).toEqual({ group: 'read', label: 'Wait', dot: STATUS_LOOK.wait.dot });
  });

  it('a thread with three conversations in three statuses: each its own, the thread the most urgent', () => {
    const t = thread('th-beds', [
      msg('tm-1', 300, 'Which roses survive clay soil?', { req: 57, round: 'A', replies: [reply('A1', 250, 'answer', 'Morden Blush.', read)] }),
      msg('tm-2', 200, 'When do the tulips go in?', { req: 58, round: 'B', replies: [reply('B1', 150, 'answer', 'Mid October.')] }),
      msg('tm-3', 100, 'How much compost for the bed?', { req: 59, round: 'C', replies: [reply('C1', 90, 'ask', 'Order 180 litres or 240?', { from: 'ask', options: ['180', '240'] })] }),
    ], { state: 'needs', tno: 4 });
    const c = conversationsOf(t)!;
    expect(c.requests.map((r) => r.status)).toEqual(['done', 'fyi', 'needs']);
    expect(c.status).toBe('needs');
    // Once the decision is his answered choice and the tulips read, the thread reads Done.
  });

  it('every conversation Done while a linked task still works: Done (the task changes nothing)', () => {
    const t = thread('th-shed', [
      msg('tm-1', 300, 'Paint the garden shed?', { req: 7, round: 'A', replies: [reply('A1', 250, 'answer', 'Painted, two coats.', read)] }),
      msg('tm-2', 200, 'And the fence?', { req: 8, round: 'B', replies: [reply('B1', 150, 'answer', 'Handed to the fence task; nothing more here.', read)] }),
    ], { tasks: ['task-fence-still-working'], tno: 5 });
    const c = conversationsOf(t)!;
    expect(c.requests.map((r) => r.status)).toEqual(['done', 'done']);
    expect(c.status).toBe('done');
  });

  it('a thread with no request data gets none, so the card keeps today\'s word', () => {
    const old = thread('th-old', [msg('tm-1', 300, 'Water the lilies?', { answer: { text: 'Watered.', at: at(200) } } as Partial<Msg>)]);
    expect(conversationsOf(old)).toBeNull();
    const badge = { group: 'read' as const, label: 'Done', dot: 'grey' };
    expect(headBadgeOf(badge, null)).toBe(badge);
  });

  it('the head takes the thread\'s word and dot, its group stays the list\'s', () => {
    const t = thread('th-mint', [msg('tm-1', 60, 'Cut back the mint?', { req: 3, round: 'A', replies: [reply('A1', 50, 'working', 'On it.')] })], { state: 'working' });
    const head = headBadgeOf({ group: 'working', label: 'Working', dot: 'x' }, conversationsOf(t));
    expect(head).toEqual({ group: 'working', label: 'In progress', dot: STATUS_LOOK.working.dot });
  });
});
