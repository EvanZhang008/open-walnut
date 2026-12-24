/**
 * The place of a box's "..." before its replies have ids (threads_keys_below; conversation-status.ts boxSnoozeSoon,
 * thread-card-box-menu.tsx). A node's file gives every one of its threads numbers and ids at its next write, so his
 * press on one card brought the key of every other card, and each of their rows grew by it. Every kind of box, in both
 * shapes a thread with no ids is stored in, goes here through the store's own write (withRequests) of another card: the
 * box has a key, or the place of one, before exactly when it has a key after. Invented garden data.
 */
import { createElement } from '../../web/node_modules/react/index.js';
import { renderToStaticMarkup } from '../../web/node_modules/react-dom/server.js';
import { describe, expect, it } from 'vitest';
import { cardView } from '@open-walnut/thread-view';
import { status5Of, type Status5Thread } from '../../src/core/org/thread-status5';
import { FIRST_MARKS, withRequests } from '../../src/core/org/thread-requests-write';
import type { OrgThread as StoredThread } from '../../src/core/org/threads-model';
import type { OrgThread } from '../../web/src/api/org-threads';
import { BOX_KINDS, boxesOfCard, type CardBox } from '../../web/src/components/org/thread-card-boxes-model';
import { CardBoxMenu } from '../../web/src/components/org/thread-card-box-menu';
import { boxSnoozeOf, boxSnoozeSoon, cardBoxStatus, conversationsOf } from '../../web/src/components/org/conversation-status';

const NOW = Date.now();
const at = (min: number) => new Date(NOW + min * 60_000).toISOString();
const HIS = { id: 'tm-00000000b001', at: at(-30), text: 'How deep do the bulbs go?', via: 'chat' };
const ANSWER = { at: at(-20), text: 'Three times their height.' };
const thread = (more: Record<string, unknown>) => ({ id: 'th-00000000b001', title: 'Tulip bed', state: 'answered', createdAt: at(-60), updatedAt: at(-5), messages: [{ ...HIS, answer: ANSWER }], ...more }) as unknown as StoredThread;
/** The card he presses. */
const OTHER = { id: 'th-00000000b002', title: 'Garden hose', state: 'answered', createdAt: at(-60), updatedAt: at(-5), messages: [{ id: 'tm-00000000b002', at: at(-30), text: 'Is the hose drained?', via: 'chat', answer: { at: at(-20), text: 'Drained.' } }] } as unknown as StoredThread;

/** One write of the node's file that is about OTHER alone, and the thread `t` it leaves. */
function pressOther(t: StoredThread): StoredThread {
  const file = { version: 1, taskId: 'node-garden', threads: [t, OTHER] } as Parameters<typeof withRequests>[0];
  const next = { ...file, threads: [t, { ...OTHER, messages: OTHER.messages.map((m) => ({ ...m, readAt: at(0) })) }] };
  return withRequests(file, next, { node: 'node-garden', marks: FIRST_MARKS, at: at(0), acts: { thread: OTHER.id, seen: 'all' } }).file.threads[0]!;
}
/** A thread filed with its requests and replies before those had numbers and ids of their own. */
const noIds = <T,>(x: T): T => JSON.parse(JSON.stringify(x, (k, v) => (k === 'n' || k === 'nextN' || (k === 'id' && String(v).startsWith('rp-')) ? undefined : v))) as T;

type Seen = { says: string | undefined; key: boolean; place: boolean };
function boxOf(stored: StoredThread, kind: string): Seen {
  const t = { ...stored, status5: status5Of(stored as unknown as Status5Thread, NOW) } as unknown as OrgThread;
  const boxes = boxesOfCard(t, cardView(t, new Set(), { reply: true }), new Set(), stored.state === 'needs', NOW);
  const lines = [...(boxes.decision ? [{ b: boxes.decision, earlier: false }] : []), ...boxes.open.map((b) => ({ b, earlier: false })), ...boxes.earlier.map((b) => ({ b, earlier: true }))];
  const x = lines.find((l) => (l.b as CardBox).kind === kind);
  expect(x, `a box of kind ${kind}`).toBeTruthy();
  const c = conversationsOf(t)!;
  return { says: cardBoxStatus(c, boxes, x!.b, { earlier: x!.earlier, below: true })?.status, key: !!boxSnoozeOf(c, boxes, [x!]), place: boxSnoozeSoon(c, boxes, [x!]) };
}

/** Every kind of box, what it says, and whether it has something to put aside once it has ids. */
const CASES: Record<string, { kind: (typeof BOX_KINDS)[number]; t: StoredThread; says: string; key: boolean }> = {
  'an unread answer': { kind: 'answer', t: thread({}), says: 'read', key: true },
  'an answer he read': { kind: 'answer', t: thread({ messages: [{ ...HIS, answer: ANSWER, readAt: at(-10) }] }), says: 'acknowledged', key: false },
  'holding words': { kind: 'holding', t: thread({ state: 'working', messages: [{ ...HIS, answer: { ...ANSWER, text: 'Looking.', interim: true } }] }), says: 'wip', key: false },
  'his words with no answer': { kind: 'waiting', t: thread({ state: 'working', messages: [HIS] }), says: 'wip', key: false },
  'the node\'s first post': { kind: 'opener', t: thread({ messages: [], opener: { from: 'node', at: at(-50), text: 'The plot plan is ready.' } }), says: 'read', key: true },
  // A summary no write has filed as a reply is not filed by the write of another card either: no key before or after.
  'news of the node\'s own, never filed': { kind: 'update', t: thread({ reply: 'The bed is dug.', replyAt: at(-5), messages: [{ ...HIS, answer: ANSWER, readAt: at(-10) }] }), says: 'read', key: false },
  'news of the node\'s own, filed': { kind: 'update', t: thread({ reply: 'The bed is dug.', replyAt: at(-5), messages: [{ ...HIS, req: 1, round: 'A', answer: ANSWER, readAt: at(-10), replies: [
    { name: 'A1', at: at(-20), filedAt: at(-20), kind: 'answer', text: ANSWER.text, from: 'answer', acted: { at: at(-10), how: 'ack' } },
    { name: 'A2', at: at(-5), filedAt: at(-5), kind: 'update', text: 'The bed is dug.', from: 'summary' }] }] }), says: 'read', key: true },
  'a decision': { kind: 'decision', t: thread({ state: 'needs', needsAt: at(-10), ask: 'When do we plant?', options: [{ id: 'o-1', label: 'March' }, { id: 'o-2', label: 'October' }] }), says: 'decide', key: true },
};

describe('a box whose replies have no id yet', () => {
  it('every kind of box is here', () => expect([...new Set(Object.values(CASES).map((c) => c.kind))].sort()).toEqual([...BOX_KINDS].sort()));

  it.each(Object.keys(CASES))('%s: before the write of another card as after', (name) => {
    const { kind, t, says, key } = CASES[name]!;
    const after = pressOther(t);
    expect(boxOf(after, kind), 'with ids').toEqual({ says, key, place: false });
    for (const [shape, before] of [['as it was written', t], ['filed before ids', noIds(after)]] as const) {
      expect(boxOf(before, kind), shape).toEqual({ says, key: false, place: key });
    }
  });
});

describe('the menu key', () => {
  const draw = (more: Record<string, unknown>) => renderToStaticMarkup(createElement(CardBoxMenu, { label: 'More for this message', onShow: null, splits: [], ...more } as Parameters<typeof CardBoxMenu>[0]));
  const NOT_YET = { waits: false, soon: true, onSelect: () => {} };
  it('is a place alone while there is nothing in it yet: unseen, unnamed, out of the tab order', () => {
    for (const html of [draw({ snooze: NOT_YET }), draw({ off: 'room' })]) {
      expect(html).toMatch(/aria-hidden="true"/);
      expect(html).toContain('visibility:hidden');
      expect(html).toContain('disabled=""');
      expect(html).toContain('tabindex="-1"');
      expect(html).not.toMatch(/aria-label|title=/);
      expect(html, 'the same key, so the same size').toContain('class="btn btn-sm btn-ghost btn-icon org-thread-box-more"');
    }
  });
  it('is drawn while something else is in it, and stays drawn, off, once his Snooze left it empty', () => {
    const split = draw({ snooze: NOT_YET, splits: [{ key: 'a', label: 'Split out', onSelect: () => {} }] });
    expect(split).toContain('aria-label="More for this message"');
    expect(split).not.toMatch(/disabled|visibility/);
    const off = draw({ off: 'key' });
    expect(off).toContain('disabled=""');
    expect(off).toContain('aria-label="More for this message"');
    expect(off).not.toContain('visibility');
  });
});
