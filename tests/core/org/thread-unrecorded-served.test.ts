/**
 * `status5.unrecorded` (thread-status5.ts unrecordedWords): the words of the node no message of a card holds, each named as his
 * Acknowledge names it, with its own status. 2026-12-27: the phone worked it out from the word of the box they stand in, which says
 * "read" for a message in it too, and drew an unread answer as read, or one answer a second time.
 */
import { describe, expect, it } from 'vitest';
import { status5Of, type Status5Thread } from '../../../src/core/org/thread-status5.js';

type Raw = Record<string, any>;
const at = (min: number) => new Date(Date.UTC(2026, 10, 10, 12, 0) - min * 60_000).toISOString();
const READ = { acted: { at: at(10), how: 'ack', by: 'human' } };
const POST = 'The beds are dug and the soil is in.', OLD = 'The larch boards come on Monday.', NEW = 'The boards came; the bed stands.';
const reply = (name: string, text: string, min: number, more: Raw = {}): Raw => ({ id: `rp-0000000000${name.toLowerCase()}`, name, kind: 'answer', from: 'answer', text, at: at(min), filedAt: at(min), ...more });
const his = (id: string, min: number, more: Raw): Raw => ({ id: `tm-00000000000${id}`, at: at(min), text: 'Which day do the boards come?', via: 'chat', req: 2, round: 'A', ...more });
const post = (more: Raw = {}): Raw => ({ text: POST, at: at(300), from: 'node', by: 'task:garden', req: 1, round: 'A', ...more });
const card = (over: Raw): Raw => ({ id: 'th-000000000001', title: 'Raised bed', state: 'answered', by: 'task:garden', createdAt: at(300), updatedAt: at(5), messages: [], ...over });
const says = (t: Raw) => { const s = status5Of(t as unknown as Status5Thread, Date.parse(at(0))); return { unrecorded: s.unrecorded, messages: Object.fromEntries(Object.entries(s.messages).filter(([id]) => id.startsWith('rp-'))) }; };

describe('the words of the node no message holds', () => {
  it('beside an unread message in the same box, each says its own', () => {
    const y = { 'rp-0000000000a1': 'read' };
    expect(says(card({ messages: [his('1', 200, { answer: { text: OLD, at: at(190) }, replies: [reply('A1', NEW, 100)] })] }))).toEqual({ unrecorded: { 'tm-000000000001': 'read' }, messages: y });
    expect(says(card({ opener: post({ replies: [reply('A1', NEW, 100, { kind: 'update', from: 'summary' })] }) }))).toEqual({ unrecorded: { opener: 'read' }, messages: y });
  });

  it('one long answer to two of his messages is the message it is kept as, also where a read cut it', () => {
    const long = `The boards come on Monday. ${'They are larch, planed on two sides and cut to length. '.repeat(6)}`.trim();
    for (const answer of [{ text: long, at: at(190) }, { text: `${long.slice(0, 199)}\u2026`, at: at(190), clipped: true }]) {
      const t = card({ messages: [his('1', 210, { answer, readAt: at(150) }), his('2', 200, { answer, readAt: at(150), replies: [reply('A1', long, 190, READ), reply('A2', NEW, 100)] })] });
      expect(says(t)).toEqual({ unrecorded: undefined, messages: { 'rp-0000000000a1': 'acknowledged', 'rp-0000000000a2': 'read' } });
    }
  });

  it('a first post or a summary of an older version is read once he read it, and stays told', () => {
    expect(says(card({ opener: post() })).unrecorded).toEqual({ opener: 'read' });
    expect(says(card({ opener: post(), entriesRead: { opener: at(300) } })).unrecorded).toEqual({ opener: 'acknowledged' });
    // One sentence of it said by a message is not the whole.
    const t = card({ reply: `${OLD} The lid is on.`, replyAt: at(30), reply_by: 'task:garden', messages: [his('1', 200, { replies: [reply('A1', 'The lid is on.', 190, { acted: { at: at(180), how: 'ack', by: 'human' } })] })] });
    expect(says(t).unrecorded).toEqual({ description: 'read' });
    expect(says({ ...t, entriesRead: { description: at(30) } }).unrecorded).toEqual({ description: 'acknowledged' });
    expect(says({ ...t, closed: { how: 'acked', at: at(5), by: 'human' } }).unrecorded).toEqual({ description: 'acknowledged' });
    expect(says({ ...t, reply_by: 'human' }).unrecorded, 'his own words are none of the node').toBeUndefined();
  });

  it('one text is named once: the summary that says the first post, or the one of the two he has not read', () => {
    const t = card({ opener: post(), reply: POST, replyAt: at(30), reply_by: 'task:garden' });
    expect(Object.keys(says(t).unrecorded ?? {})).toHaveLength(1);
    expect(Object.values(says(t).unrecorded ?? {})).toEqual(['read']);
  });

  it('is left out where every word is a message', () => {
    expect('unrecorded' in status5Of(card({ opener: post({ id: 'rp-0000000000b1', replies: [reply('A1', POST, 300, { from: 'opener', kind: 'update' })] }), reply: NEW, replyAt: at(100), messages: [his('1', 200, { answer: { text: NEW, at: at(100) }, replies: [reply('A1', NEW, 100)] })] }) as unknown as Status5Thread, Date.parse(at(0)))).toBe(false);
  });
});
