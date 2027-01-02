/**
 * Each conversation's own status and the thread's status from them (experiment
 * threads_conversation_status, web/src/components/org/conversation-status.ts). Invented garden data.
 *
 * Fails when a RequestStatus has no place in the one table (word, tone, dot), when the thread's status
 * is not the most urgent of its conversations for any combination, when a linked task still working
 * changes a thread whose conversations are all Done, when a thread with no request data gets a status
 * of its own (it must keep today's word).
 * With the server's five-status served (`status5`, src/core/org/thread-status5.ts), fails when the head
 * does not read it, says another word than his design's, or a thread served without it does not read
 * today's rule. A box's (boxStatusOf): fails when a box of any kind has no status, when it is not its
 * message's served one (Wait with the time it comes back), when his ask with no answer yet is not WIP, or
 * when a thread served without it does not read main's rule. The boxes as drawn: card-message-rows.test.ts.
 */
import { describe, expect, it } from 'vitest';
import { REQUEST_STATUSES, type RequestStatus, type ThreadReply } from '../../src/core/org/thread-requests';
import { asksByStatus, boxStatusOf, cardBoxStatus, cardHeadStatus, conversationsOf, greyBox, headBadgeOf, heldHeadStatus, mostUrgentOf, quietBox, STATUS_LOOK, threadStatusOf, treeBadgeOf, URGENCY } from '../../web/src/components/org/conversation-status';
import { endedOf, endedWord } from '../../web/src/components/org/decision-ended';
import { BOX_KINDS } from '../../web/src/components/org/thread-card-boxes-model';
import { MESSAGE_STATUSES5, STATUS5_WORDS, status5Of, THREAD_STATUSES5, type MessageStatus5, type ThreadStatus5 } from '../../src/core/org/thread-status5';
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
    for (const s of [...REQUEST_STATUSES, ...THREAD_STATUSES5, ...MESSAGE_STATUSES5]) {
      const look = STATUS_LOOK[s];
      expect(look, `${s} has no place in STATUS_LOOK`).toBeDefined();
      expect(look.word.trim(), `${s} word`).not.toBe('');
      expect(look.tone, `${s} tone`).toBeTruthy();
      expect(look.dot, `${s} dot`).toBeTruthy();
    }
    expect(Object.keys(STATUS_LOOK).sort()).toEqual([...new Set([...REQUEST_STATUSES, ...THREAD_STATUSES5, ...MESSAGE_STATUSES5])].sort());
    expect([...URGENCY].sort(), 'every status has an urgency').toEqual([...REQUEST_STATUSES].sort());
  });

  it('reads the words he knows, red only for Needs you', () => {
    expect(REQUEST_STATUSES.map((s) => STATUS_LOOK[s].word)).toEqual(['Needs you', 'Needs you', 'WIP', 'Done']);
    expect(REQUEST_STATUSES.filter((s) => STATUS_LOOK[s].tone === 'error')).toEqual(['needs', 'fyi']);
  });

  it('reads his design\'s five words for the served status, red only for what needs him, Done said one way', () => {
    expect(THREAD_STATUSES5.map((s) => STATUS_LOOK[s].word)).toEqual(['Needs you', 'Needs you', 'WIP', 'Snoozed', 'Done']);
    expect(THREAD_STATUSES5.map((s) => STATUS_LOOK[s].word)).toEqual(THREAD_STATUSES5.map((s) => STATUS5_WORDS[s]));
    expect(THREAD_STATUSES5.filter((s) => STATUS_LOOK[s].tone === 'error')).toEqual(['decide', 'read']);
    expect(MESSAGE_STATUSES5.map((s) => STATUS_LOOK[s].word)).toEqual(['Needs you', 'Needs you', 'Snoozed', 'Acknowledged']);
    expect(MESSAGE_STATUSES5.map((s) => STATUS_LOOK[s].word)).toEqual(MESSAGE_STATUSES5.map((s) => STATUS5_WORDS[s]));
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

  it('a thread with no request data reads the served status first: its head says it, its answer in the box still his to read (review r1, 6)', () => {
    const old = thread('th-old2', [msg('tm-1', 300, 'Water the lilies?', { answer: { text: 'Watered.', at: at(200) } } as Partial<Msg>)], { status5: { thread: 'read', messages: { 'tm-1': 'acknowledged' } } });
    const c = conversationsOf(old)!;
    expect(c).toEqual({ requests: c.requests, status: 'read', of: old });
    expect(boxStatusOf(c, { key: 'tm-1', kind: 'answer', messages: [{ id: 'tm-1' }], text: 'Watered.', ack: {} })).toEqual({ status: 'read' });
    expect(headBadgeOf({ group: 'read', label: 'Done', dot: 'x' }, c)).toEqual({ group: 'read', label: 'Needs you', dot: STATUS_LOOK.read.dot });
  });

  it('the head says the served status', () => {
    const t = thread('th-pond', [
      msg('tm-1', 60, 'Is the pond pump on?', { req: 4, round: 'A', replies: [reply('A1', 50, 'answer', 'It runs, the water is clear.')] }),
    ], { state: 'answered', tno: 7, status5: { thread: 'wait', messages: { 'tm-1': 'acknowledged' } } });
    const c = conversationsOf(t)!;
    expect(c.status).toBe('wait');
    expect(headBadgeOf({ group: 'read', label: 'Done', dot: 'x' }, c)).toEqual({ group: 'read', label: 'Snoozed', dot: STATUS_LOOK.wait.dot });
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
    const head = headBadgeOf({ group: 'working', label: 'WIP', dot: 'x' }, conversationsOf(t));
    expect(head).toEqual({ group: 'working', label: 'WIP', dot: STATUS_LOOK.working.dot });
  });
});

describe('a row of the Tree', () => {
  const served = (own: ThreadStatus5, treeStatus?: ThreadStatus5) => ({ status5: { thread: own, messages: {}, boxes: {} }, ...(treeStatus ? { treeStatus } : {}) }) as unknown as OrgThread;
  const badge = { group: 'working' as const, label: 'WIP', dot: 'x' };
  it('says the most urgent of everything below it, its group the list\'s; its card says its own', () => {
    expect(treeBadgeOf(badge, served('wip', 'decide'))).toEqual({ group: 'working', label: STATUS5_WORDS.decide, dot: STATUS_LOOK.decide.dot });
    expect(treeBadgeOf({ group: 'done', label: 'Closed', dot: 'x' }, served('done', 'wip')).label).toBe('WIP');
    // The one a card in the List asks: what is below it changes nothing there.
    expect(threadStatusOf(served('wip', 'decide') as Parameters<typeof threadStatusOf>[0], [])).toBe('wip');
  });
  it('keeps its own word with nothing more urgent below, or once its own is as urgent on the page', () => {
    expect(treeBadgeOf(badge, served('wip'))).toBe(badge);
    expect(treeBadgeOf(badge, served('read', 'wip'))).toBe(badge);
    expect(treeBadgeOf(badge, {} as OrgThread)).toBe(badge);
  });
});

describe('which conversation a box draws, a thread served without the five-status', () => {
  const t = thread('th-plot', [
    msg('tm-1', 300, 'Dig the potato rows?', { req: 11, round: 'A', replies: [reply('A1', 250, 'answer', 'Dug.', read)] }),
    msg('tm-2', 200, 'Net the berries?', { req: 12, round: 'B', replies: [reply('B1', 150, 'ask', 'Fine net or coarse?', { from: 'ask', options: ['fine', 'coarse'] })] }),
  ], { state: 'needs', opener: { from: 'node', at: at(400), text: 'The plot plan is ready.', req: 10, round: 'A', replies: [reply('A1', 400, 'update', 'The plot plan is ready.', { from: 'opener' })] }, tno: 6 });
  const c = conversationsOf(t)!;
  const said = (b: Parameters<typeof boxStatusOf>[1]) => boxStatusOf(c, b)?.status;

  it('by his messages, by its key, the opener box, the decision box; the node\'s own update is the newest\'s', () => {
    expect(c.requests.map((r) => r.status)).toEqual(['fyi', 'done', 'needs']);
    expect(said({ key: 'tm-1', kind: 'answer', messages: [{ id: 'tm-1' }] })).toBe('done');
    expect(said({ key: 'tm-2' })).toBe('needs');
    expect(said({ key: 'opener', kind: 'opener', messages: [] })).toBe('fyi');
    expect(said({ key: 'decision', kind: 'decision', messages: [] })).toBe('needs');
    // The node's own update: the newest conversation, the one its summary speaks for.
    expect(said({ key: 'description', kind: 'update', messages: [] })).toBe('needs');
    // Its words stored as a reply of one conversation (the opener's first post here): that one.
    expect(said({ key: 'description', kind: 'update', messages: [], text: 'The plot plan  is ready.' })).toBe('fyi');
  });

  it('a box of his messages from two conversations reads the more urgent', () => {
    expect(said({ key: 'tm-1', messages: [{ id: 'tm-1' }, { id: 'tm-2' }] })).toBe('needs');
  });

  it('every kind of box has a status, served the five-status or not', () => {
    const served = conversationsOf({ ...t, status5: status5Of(t as never, NOW) } as OrgThread)!;
    for (const kind of BOX_KINDS) {
      const b = { key: kind === 'opener' ? 'opener' : kind === 'decision' ? 'decision' : kind === 'update' ? 'description' : 'tm-unknown', kind, messages: [] };
      expect(boxStatusOf(c, b), `a ${kind} box`).not.toBeNull();
      expect(boxStatusOf(served, b), `a ${kind} box, served`).not.toBeNull();
    }
  });
});

describe('a box reads its message\'s served status', () => {
  const UNTIL = new Date(NOW + 3 * 3_600_000).toISOString();
  const one = (replies: ThreadReply[], more: Record<string, unknown> = {}) => {
    const t = thread('th-net', [msg('tm-1', 60, 'Net the berries?', { req: 4, round: 'A', replies })], { state: 'answered', tno: 5, ...more });
    return conversationsOf({ ...t, status5: status5Of(t as never, NOW) } as OrgThread)!;
  };
  const box = { key: 'tm-1', kind: 'answer', messages: [{ id: 'tm-1' }] };

  it('every message status, served by its id: the box says it, a snoozed one with its time', () => {
    for (const s of MESSAGE_STATUSES5) {
      const t = thread('th-net', [msg('tm-1', 60, 'Net the berries?', { req: 4, round: 'A', replies: [reply('A1', 50, 'answer', 'Netted.', { id: 'rp-1', snoozed: { until: UNTIL, by: 'person', at: at(1) } } as Partial<ThreadReply>)] })],
        { tno: 5, status5: { thread: 'read', messages: { 'tm-1': 'acknowledged', 'rp-1': s } as Record<string, MessageStatus5> } });
      expect(boxStatusOf(conversationsOf(t)!, { ...box, text: 'Netted.' }), s).toEqual({ status: s, ...(s === 'wait' ? { until: UNTIL } : {}) });
    }
  });

  it('his ask with no answer yet is WIP, only "on it" too; answered it is his to read, acknowledged it says so', () => {
    expect(boxStatusOf(one([], { state: 'working' }), box)).toEqual({ status: 'wip' });
    expect(boxStatusOf(one([reply('A1', 50, 'working', 'On it.')], { state: 'working' }), box)).toEqual({ status: 'wip' });
    expect(boxStatusOf(one([reply('A1', 50, 'answer', 'Netted.')]), { ...box, text: 'Netted.' })).toEqual({ status: 'read' });
    expect(boxStatusOf(one([reply('A1', 50, 'answer', 'Netted.', read)]), { ...box, text: 'Netted.' })).toEqual({ status: 'acknowledged' });
    expect(boxStatusOf(one([reply('A1', 50, 'answer', 'Netted.', { snoozed: { until: UNTIL, by: 'person', at: at(1) } } as Partial<ThreadReply>)]), { ...box, text: 'Netted.' })?.status, 'a reply written before ids: the rule reads it').toBe('read');
  });

  // 2026-12-24: answered and asked again in one reply, his question read "WIP" right over its answer.
  // Since 2026-12-26 a decision asked for a Request counts as its reply: while that decision waits, the Request needs the user, whatever else in it the user has already read.
  it('his ask met by a decision that waits needs him, also over words he has acknowledged; one that answers none leaves it as it was', () => {
    const more = { state: 'needs', ask: 'Green netting or white?', needsAt: at(50) }, asks = (over: object = {}) => reply('A2', 50, 'ask', 'About five feet, so netting. Green or white?', { ask: 'Green netting or white?', options: ['Green', 'White'], ...over } as Partial<ThreadReply>);
    const his = { ...box, kind: 'waiting', decisionApart: true, question: 'waits' } as const;
    for (const c of [one([asks()], more), one([reply('A1', 55, 'answer', 'Netted.', read), asks()], more)]) for (const b of [his, { ...his, waits: false }, { ...his, text: 'Netted.' }]) {
      expect(boxStatusOf(c, b as never), JSON.stringify(b)).toEqual({ status: 'decide' });
      expect(boxStatusOf(c, { ...b, question: 'made' } as never), 'he has just made it').toEqual({ status: 'acknowledged', ended: { how: 'replied' } });
    }
    expect(boxStatusOf(one([asks({ noAnswer: true })], more), his)?.status).toBe('wip');
    // By conversation the question is an item of its own, which asks him: this one does not ask it a second time.
    expect(asksByStatus(one([asks()], more), { ...box, kind: 'waiting' } as never)).not.toBe('asks');
    // He picked on it and the work goes on: what was answered stays answered.
    const picked = one([reply('A1', 50, 'ask', 'About five feet, so netting. Green or white?', { acted: { at: at(40), how: 'chose' } } as Partial<ThreadReply>)], { state: 'working' });
    expect(boxStatusOf(picked, { ...his, waits: false })).toEqual({ status: 'acknowledged' });
  });

  // A handled message must not say WIP: the lists that show it would report work nobody waits for.
  it('his ask says WIP only while the server says he waits there: he heard the "on it", or read the answer elsewhere that covers it', () => {
    const his = (id: string, waits?: false) => ({ key: id, kind: 'holding', messages: [{ id }], ...(waits === false ? { waits } : {}) });
    const heard = one([reply('A1', 50, 'working', 'On it.', read)], { state: 'working' });
    expect(boxStatusOf(heard, his('tm-1'))).toEqual({ status: 'acknowledged' });
    const two = (acted: Partial<ThreadReply>) => {
      const t = thread('th-net', [msg('tm-1', 60, 'Net the berries?', { req: 4, round: 'A', replies: [reply('A1', 59, 'working', 'On it.')] }), msg('tm-2', 55, 'And the figs?', { req: 5, round: 'B', replies: [reply('B1', 50, 'answer', 'Both are netted.', acted)] })], { state: 'pending', tno: 5 });
      return conversationsOf({ ...t, status5: status5Of(t as never, NOW) } as OrgThread)!;
    };
    expect(boxStatusOf(two(read), his('tm-1'))).toEqual({ status: 'acknowledged' });
    // 2026-12-25: with nothing in it to read or press it asked him all the same. The answer asks in the box it is kept in, alone or drawn with this one.
    expect(boxStatusOf(two({}), his('tm-1')), 'the answer elsewhere is not read').toEqual({ status: 'acknowledged' });
    const answer = { key: 'tm-2', kind: 'answer', text: 'Both are netted.', messages: [{ id: 'tm-2' }], ack: {} };
    for (const b of [answer, { ...answer, key: 'tm-1', messages: [{ id: 'tm-1' }, { id: 'tm-2' }] }]) {
      expect(boxStatusOf(two({}), b as never), JSON.stringify(b)).toMatchObject({ status: 'read' });
      expect(quietBox(two({}), { decision: null, open: [] } as never, { ...box, ...b } as never), 'its answer stays in the open').toBe(false);
    }
    expect(boxStatusOf(one([], { state: 'answered' }), { ...his('tm-1'), kind: 'waiting' }), 'a finished thread, and nobody said a word to it').toEqual({ status: 'wip' });
    // An emoji was its whole answer (message-reactions.ts): drawn anew, its Request is behind the line of those he is done with, not one that waits.
    const marked = (more: object) => ({ key: 'tm-1', kind: 'waiting', messages: [{ id: 'tm-1', ...more }] }), was = one([], { state: 'answered' });
    const after = { ...was, of: { ...was.of!, status5: { ...was.of!.status5, thread: 'done', unanswered: [], boxes: { 'tm-1': 'acknowledged' } } } } as never;
    expect([boxStatusOf(after, marked({ asksNothing: { by: 'agent', at: at(2) } }))?.status, boxStatusOf(after, marked({}))?.status]).toEqual(['acknowledged', 'wip']);
  });

  it('only what he is done with is one line: his question with no answer yet stays open, as do an answer to read and a decision', () => {
    const quiet = (t: Parameters<typeof boxStatusOf>[0], b: object = {}) => quietBox(t, { decision: null, open: [] } as never, { ...box, ...b } as never);
    expect(quiet(one([], { state: 'working' }))).toBe(false);
    expect(quiet(one([reply('A1', 50, 'working', 'On it.')], { state: 'working' }))).toBe(false);
    expect(quiet(one([reply('A1', 50, 'answer', 'Netted.')]), { text: 'Netted.', ack: {} })).toBe(false);
    expect(quiet(one([reply('A1', 50, 'answer', 'Netted.', read)]), { text: 'Netted.' })).toBe(true);
  });

  it('grey follows the status alone: what he has done his part on, never a question still waiting nor an answer to read', () => {
    const grey = (t: Parameters<typeof boxStatusOf>[0], b: object = {}) => greyBox(t, { decision: null, open: [] } as never, { ...box, ...b } as never);
    expect(grey(one([], { state: 'working' }))).toBe(false);
    expect(grey(one([reply('A1', 50, 'working', 'On it.')], { state: 'working' }), { kind: 'holding' })).toBe(false);
    expect(grey(one([reply('A1', 50, 'working', 'On it.', read)], { state: 'working' }), { kind: 'holding' })).toBe(true);
    expect(grey(one([reply('A1', 50, 'answer', 'Netted.')]), { text: 'Netted.', ack: {} })).toBe(false);
    expect(grey(one([reply('A1', 50, 'answer', 'Netted.', read)]), { text: 'Netted.' })).toBe(true);
  });

  it('a box with an Acknowledge asks him to read it, whatever its words were filed as', () => {
    expect(boxStatusOf(one([reply('A1', 50, 'answer', 'Netted.', read)]), { ...box, text: 'Netted.', ack: {} })).toEqual({ status: 'read' });
  });
});

describe('the head of a card his press greys', () => {
  /** `served`: what the server says of the thread now; `left`: what his press leaves on it, once known. */
  const head = (served: 'read' | 'decide' | 'wait' | 'wip' | 'done', left?: 'read' | 'decide' | 'wip' | 'done') => cardHeadStatus({ status: served }, { closed: false, ...(left ? { left } : {}) })
  it('is the word the server says of the thread, with only his own press laid over it', () => {
    for (const served of ['read', 'decide', 'wait', 'wip', 'done'] as const) expect(head(served)).toBe(served)
    expect(head('read', 'wip'), 'read by his press, before the server says so').toBe('wip')
    expect(head('read', 'read'), 'another message of it is still his').toBe('read')
    expect(head('wait', 'wip'), 'the server has said what comes next').toBe('wait')
    expect(cardHeadStatus({ status: 'read' }, { closed: true })).toBe('done')
  })
  it('says what the server says next, and holds its word till the server says it: never a WIP no one said', () => {
    expect(head('read')).toBe('read')
    expect(heldHeadStatus('read', head('read')), 'his press still out').toBe('read')
    for (const next of ['wait', 'wip', 'done'] as const) expect(heldHeadStatus('read', head(next)), next).toBe(next)
    expect(heldHeadStatus('read', head('read')), 'after his Undo').toBe('read')
    expect(heldHeadStatus('wait', head('read')), 'after his Undo on a card drawn anew since his press').toBe('read')
    expect(heldHeadStatus('decide', 'read'), 'a decision he answered, another message unread').toBe('decide')
    expect(heldHeadStatus('decide', 'wip'), 'a decision he answered: the server asks nothing of him any more').toBe('wip')
    // What his press leaves is known (thread-left.ts leftOnPress): the head says it, after a choice too (tests/web/thread-pressed.test.ts).
    expect(heldHeadStatus('decide', 'decide', 'read'), 'a decision he answered, another message unread: what is left').toBe('read')
    expect(heldHeadStatus('decide', 'decide', 'wip'), 'a decision he answered, nothing else his').toBe('wip')
  })
})

describe('a message his press greys keeps its own status word', () => {
  const key = { id: 'tm-poles0001', at: '2026-12-18T09:00:00.000Z' }
  /** One answer, its box drawn as at his press (its Acknowledge still on it); `served`: what the server says of that message now. */
  const word = (served: 'read' | 'acknowledged', greyed: boolean, more: Record<string, unknown> = {}) => {
    const of = { id: 'th-poles0000001', title: 'Bean poles', state: 'answered', createdAt: key.at, updatedAt: key.at, status5: { thread: 'done', messages: { [key.id]: served }, boxes: {} },
      messages: [{ id: key.id, at: key.at, text: 'Are the poles up?', via: 'chat', answer: { text: 'All eight.', at: key.at }, replies: [reply('A1', 5, 'answer', 'All eight.', { id: key.id })] }], ...more } as unknown as Parameters<typeof conversationsOf>[0]
    const box = { key: key.id, ackId: key.id, kind: 'exchange', messages: of.messages, text: 'All eight.', at: key.at, ack: key }
    const boxes = { decision: null, open: [box], earlier: [] } as unknown as Parameters<typeof cardBoxStatus>[1]
    return cardBoxStatus(conversationsOf(of)!, boxes, boxes.open[0]!, { earlier: false, below: true, ...(greyed ? { greyed: (a: { id: string }) => a.id === key.id } : {}) })?.status
  }
  it('with its key live it asks to be read; greyed by his press it says what the server says of it, never "Needs you"', () => {
    expect(word('read', false)).toBe('read')
    expect(word('acknowledged', false), 'drawn as at his press, key and all').toBe('read')
    expect(word('acknowledged', true), 'his Acknowledge filed').toBe('acknowledged')
    expect(word('read', true), 'his press still out: nothing asks him to read it').not.toBe('read')
  })
  it('the decision he answered, its box drawn as at his press, says what a decision that stands no more says; standing, it asks him to decide', () => {
    const of = { id: 'th-poles0000002', title: 'Bean poles', state: 'needs', ask: 'Hazel or bamboo?', createdAt: key.at, updatedAt: key.at, status5: { thread: 'decide', messages: { decision: 'decide' }, boxes: {} }, messages: [] } as unknown as Parameters<typeof conversationsOf>[0]
    const decision = { key: 'decision', ackId: 'decision', kind: 'decision', text: 'Hazel or bamboo?', at: key.at }
    const boxes = { decision, open: [], earlier: [] } as unknown as Parameters<typeof cardBoxStatus>[1]
    const says = (greyed?: (a: { id: string }) => boolean) => cardBoxStatus(conversationsOf(of)!, boxes, boxes.decision!, { earlier: false, below: true, ...(greyed ? { greyed } : {}) })?.status
    expect(says()).toBe('decide')
    expect(says((a) => a.id === key.id), 'another box greyed: the decision still stands').toBe('decide')
    expect(says((a) => a.id === 'decision'), 'his answer greyed it').toBe('acknowledged')
    const how = (acked: boolean) => cardBoxStatus(conversationsOf(of)!, boxes, boxes.decision!, { earlier: false, below: true, greyed: (a) => a.id === 'decision', acked })
    expect(how(false)?.ended).toEqual({ how: 'replied' })
    expect(how(true), 'acknowledged without choosing: nothing was replied').toEqual({ status: 'acknowledged' })
  })
})

describe('how a question that waits no more ended (status5.ended, decision-ended.ts)', () => {
  const ASKED = 'Do we take the bench away?', PICK = { pick: { id: 'no', label: 'Leave the bench' } };
  const opened = (acted: ThreadReply['acted'] | undefined, ended: Record<string, 'replied' | 'history'> | undefined, status: MessageStatus5 = 'acknowledged') => ({
    ...thread('bench', [], { state: 'working' }), opener: { id: 'tm-post', at: at(60), text: ASKED, from: 'node', replies: [reply('A1', 60, 'ask', ASKED, { id: 'rp-ask', from: 'opener', ...(acted ? { acted } : {}) })] },
    status5: { thread: 'wip', messages: { 'rp-ask': status, 'tm-post': status }, boxes: status === 'decide' ? {} : { opener: status }, ...(ended ? { ended } : {}) },
  }) as unknown as OrgThread;
  const says = (t: OrgThread) => boxStatusOf(conversationsOf(t)!, { key: 'opener', kind: 'opener', text: ASKED });
  const chose = { at: at(5), how: 'choice' as const, ...PICK };

  it.each([
    ['his option', opened(chose, { 'rp-ask': 'replied', opener: 'replied' }), { how: 'replied', pick: 'Leave the bench' }, 'Replied (Chose Leave the bench)'],
    ['his own words', opened({ at: at(5), how: 'choice' }, { 'rp-ask': 'replied', opener: 'replied' }), { how: 'replied' }, 'Replied'],
    ['told of the first post alone', opened(chose, { opener: 'replied' }), { how: 'replied', pick: 'Leave the bench' }, 'Replied (Chose Leave the bench)'],
    ['told by the first post\'s own id', opened(chose, { 'tm-post': 'replied' }), { how: 'replied', pick: 'Leave the bench' }, 'Replied (Chose Leave the bench)'],
    ['withdrawn: he pressed nothing, and it says why it asks no more', opened(undefined, { 'rp-ask': 'history', opener: 'history' }), { how: 'history' }, 'No longer asked'],
  ])('%s', (_name, t, ended, word) => {
    const s = says(t)!;
    expect(s).toEqual({ status: 'acknowledged', ended });
    expect(endedWord(s.ended!)).toBe(word);
  });
  it('is not said of one he acknowledged, of one that waits, nor by a server that does not say it, however it was acted on', () => {
    expect(says(opened({ at: at(5), how: 'ack' }, undefined))).toEqual({ status: 'acknowledged' });
    expect(says(opened(chose, undefined))).toEqual({ status: 'acknowledged' });
    expect(says(opened(undefined, undefined, 'decide'))?.ended).toBeUndefined();
  });
  it('a question put otherwise is one with the one it took the place of: the pick stands on either', () => {
    const t = opened(chose, { 'rp-ask': 'history', 'rp-new': 'replied' }) as OrgThread & { opener: { replies: ThreadReply[] } };
    t.opener.replies.push(reply('A2', 50, 'ask', 'The bench: away, or not?', { id: 'rp-new', replaces: 'A1' }));
    expect(endedOf(t, 'rp-new')).toEqual({ how: 'replied', pick: 'Leave the bench' });
  });
});
