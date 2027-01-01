/**
 * `status5.unrecorded` (thread-status5.ts unrecordedWords): the words of the node no message of a card holds, each named as his
 * Acknowledge names it, with its own status. 2026-12-27: the phone worked it out from the word of the box they stand in, which says
 * "read" for a message in it too, and drew an unread answer as read, or one answer a second time.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import fsp from 'node:fs/promises';
import { createMockConstants } from '../../helpers/mock-constants.js';

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-thread-unrecorded-served'));

import { WALNUT_HOME } from '../../../src/constants.js';
import { closeThreadsDb } from '../../../src/core/org/threads-db.js';
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js';
import * as store from '../../../src/core/org/threads-store.js';
import { newestWords } from '../../../src/core/org/thread-one-wording.js';
import { status5Of, type Status5Thread } from '../../../src/core/org/thread-status5.js';
import { answerMark } from '../../../src/core/org/answer-mark.js';
import { named } from '../../../src/core/org/which-message-name.js';
import { STORED_ROWS } from '../../helpers/unrecorded-rows.js';

type Raw = Record<string, any>;
const at = (min: number) => new Date(Date.UTC(2026, 10, 10, 12, 0) - min * 60_000).toISOString();
const READ = { acted: { at: at(10), how: 'ack', by: 'human' } };
const POST = 'The beds are dug and the soil is in.', OLD = 'The larch boards come on Monday.', NEW = 'The boards came; the bed stands.';
const reply = (name: string, text: string, min: number, more: Raw = {}): Raw => ({ id: `rp-0000000000${name.toLowerCase()}`, name, kind: 'answer', from: 'answer', text, at: at(min), filedAt: at(min), ...more });
const his = (id: string, min: number, more: Raw): Raw => ({ id: `tm-00000000000${id}`, at: at(min), text: 'Which day do the boards come?', via: 'chat', req: 2, round: 'A', ...more });
const post = (more: Raw = {}): Raw => ({ text: POST, at: at(300), from: 'node', by: 'task:garden', req: 1, round: 'A', ...more });
const card = (over: Raw): Raw => ({ id: 'th-000000000001', title: 'Raised bed', state: 'answered', by: 'task:garden', createdAt: at(300), updatedAt: at(5), messages: [], ...over });
// As the store hands the card out: its words say which message they are.
const says = (t: Raw) => { const s = status5Of(named(t as never) as unknown as Status5Thread, Date.parse(at(0))); return { unrecorded: s.unrecorded, messages: Object.fromEntries(Object.entries(s.messages).filter(([id]) => id.startsWith('rp-'))) }; };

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

  it('an answer or a first post that is the summary is that message, for a press on the summary is not taken there', () => {
    const answer = { text: OLD, at: at(190) };
    const t = card({ reply: OLD, replyAt: at(190), reply_by: 'task:garden', messages: [his('1', 200, { answer, answerFiled: answerMark(answer as never), replies: [reply('A1', NEW, 100)] })] });
    expect(says(t).unrecorded).toEqual({ 'tm-000000000001': 'read' });
    expect(says(card({ opener: post(), reply: POST, replyAt: at(300), reply_by: 'task:garden' })).unrecorded).toEqual({ opener: 'read' });
    // Written again an hour later it has a mark of its own.
    expect(says(card({ opener: post(), reply: POST, replyAt: at(240), reply_by: 'task:garden' })).unrecorded).toEqual({ opener: 'read', description: 'read' });
  });

  it('a card with words of the node under no number yet names none: a client would take the list for all of them', () => {
    const answer = { text: OLD, at: at(190) }, summary = { reply: NEW, replyAt: at(100), reply_by: 'task:garden' };
    expect(says(card({ ...summary, messages: [{ ...his('1', 200, { answer }), req: undefined }] })).unrecorded).toBeUndefined();
    expect(says(card({ ...summary, opener: { ...post(), req: undefined } })).unrecorded).toBeUndefined();
    // His own message with no number and no words of the node's under it is none.
    expect(says(card({ ...summary, messages: [{ ...his('1', 200, {}), req: undefined }] })).unrecorded).toEqual({ description: 'read' });
  });

  it('is left out where every word is a message', () => {
    expect('unrecorded' in status5Of(named(card({ opener: post({ id: 'rp-0000000000b1', replies: [reply('A1', POST, 300, { from: 'opener', kind: 'update' })] }), reply: NEW, replyAt: at(100), messages: [his('1', 200, { answer: { text: NEW, at: at(100) }, replies: [reply('A1', NEW, 100)] })] }) as never) as unknown as Status5Thread, Date.parse(at(0)))).toBe(false);
  });
});

/** Made-up cards: each way a first post, an answer and a summary can stand beside each other. */
const MADE: Array<[string, Raw]> = [];
{
  const read = { acted: { at: at(80), how: 'ack', by: 'human' } }, answer = { text: OLD, at: at(190) }, kept = { answer, answerFiled: answerMark(answer as never) };
  const POSTS: Record<string, Raw> = { 'no first post': {}, 'a first post kept alone': { opener: post() }, 'one with an unread update': { opener: post({ replies: [reply('A1', 'The path is swept.', 280, { kind: 'update', from: 'summary' })] }) },
    'a first post read': { opener: post({ id: 'rp-0000000000c1', replies: [reply('A1', POST, 300, { from: 'opener', kind: 'update', id: undefined, ...read })] }) } };
  const ANSWERS: Record<string, Raw[]> = { 'no message': [], 'an answer kept alone': [his('1', 200, kept)], 'one with an unread reply': [his('1', 200, { ...kept, replies: [reply('A1', NEW, 100)] })],
    'one read by its mark, with an unread reply': [his('1', 200, { ...kept, readAt: at(150), replies: [reply('A1', NEW, 100)] })], 'one answer to two messages': [his('1', 210, kept), his('2', 200, { ...kept, req: 3 })] };
  const SUMMARIES: Record<string, Raw> = { 'no summary': {}, 'the answer as summary': { reply: OLD, replyAt: at(190) }, 'the answer again later': { reply: OLD, replyAt: at(60) }, 'the first post as summary': { reply: POST, replyAt: at(300) },
    'the first post again later': { reply: POST, replyAt: at(60) }, 'a summary of its own': { reply: 'The twine is bought.', replyAt: at(60) }, 'an older one of its own': { reply: 'The twine is bought.', replyAt: at(195) } };
  for (const [p, o] of Object.entries(POSTS)) for (const [a, messages] of Object.entries(ANSWERS)) for (const [m, summary] of Object.entries(SUMMARIES)) for (const state of ['answered', 'working']) {
    if (!o.opener && !messages.length) continue;
    MADE.push([`${p}, ${a}, ${m}, ${state}`, card({ ...o, messages, ...summary, ...(summary.reply ? { reply_by: 'task:garden' } : {}), state })]);
  }
}

describe('each word served as unread is taken by the write under its id, and no other changes', () => {
  let count = 0;
  beforeAll(() => { _resetThreadsBackendForTesting(false); });
  afterAll(async () => { _resetThreadsBackendForTesting(undefined); closeThreadsDb(); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }); });
  const put = async (row: Raw) => {
    const node = `node-unrecorded-${++count}`;
    await fsp.mkdir(`${WALNUT_HOME}/org/threads`, { recursive: true });
    await fsp.writeFile(`${WALNUT_HOME}/org/threads/${node}.json`, JSON.stringify({ version: 1, taskId: node, threads: [{ titled: true, tno: 1, ...row }] }));
    return node;
  };
  /** The card as its page reads it. */
  const served = async (node: string): Promise<Raw> => { const t = newestWords((await store.readThreads(node)).threads[0]! as never) as unknown as Raw; return { ...t, status5: status5Of(t as unknown as Status5Thread, Date.now()) }; };
  const slotOf = (t: Raw, id: string): Raw => (id === 'opener' ? t.opener : id === 'description' ? { text: t.reply, at: t.replyAt } : t.messages.find((m: Raw) => m.id === id).answer);
  /** Every word of the node's on it, wherever it stands (a press may file another as a message of its own), with its status. One answer to several messages is one. */
  const words = (t: Raw): Map<string, string> => new Map([
    ...[t.opener, ...t.messages].filter(Boolean).flatMap((m: Raw) => (m.replies ?? []).map((r: Raw) => [`${r.text} (${r.at})`, t.status5.messages[r.id ?? t.opener.id]] as const)),
    ...Object.entries(t.status5.unrecorded ?? {}).map(([id, s]) => { const x = slotOf(t, id); return [`${x.text} (${x.at})`, s as string] as const; }),
  ].sort(([a], [b]) => a.localeCompare(b)));

  const ROWS: Array<[string, Raw]> = [...STORED_ROWS.map((r): [string, Raw] => [r.name, { id: 'th-000000000001', by: 'task:garden', createdAt: at(300), updatedAt: at(5), ...r.row('task:garden') }]), ...MADE];
  it('on every row', async () => {
    const wrong: string[] = [];
    let pressed = 0;
    for (const [name, row] of ROWS) {
      const first = await served(await put(row));
      for (const [id, status] of Object.entries(first.status5.unrecorded ?? {})) {
        if (status !== 'read') continue;
        pressed += 1;
        const node = await put(row), was = await served(node), slot = slotOf(was, id);
        try { await store.patchThread(node, row.id, { ack_answers: [{ id, at: slot.at }] } as never, 'human'); } catch (e) { wrong.push(`${name}: ${id} refused: ${(e as Error).message}`); continue; }
        const now = await served(node), before = words(was), after = words(now), key = `${slot.text} (${slot.at})`;
        if (now.status5.unrecorded?.[id] === 'read') wrong.push(`${name}: ${id} is unread still`);
        // Read, it stays told; a summary that another message says as well by now is that message.
        const said = !after.has(key) && [...after.keys()].some((k) => k.startsWith(`${slot.text} (`));
        if (said) before.delete(key); else before.set(key, 'acknowledged');
        // The store's own rule (saidIn): the summary he read takes the earlier lines it gave the node, which are messages with keys, not words this field names.
        if (id === 'description') for (const r of [was.opener, ...was.messages].filter(Boolean).flatMap((m: Raw) => m.replies ?? [])) if (r.from === 'summary' && r.at <= slot.at) before.set(`${r.text} (${r.at})`, 'acknowledged');
        // The act files the other unread words as messages: a second copy of one, kept as the summary, is that message now, unread as it was.
        const textOf = (k: string) => k.slice(0, k.lastIndexOf(' ('));
        for (const [k, s] of before) if (!after.has(k) && [...after].some(([x, is]) => is === s && textOf(x) === textOf(k))) before.delete(k);
        if (JSON.stringify([...after]) !== JSON.stringify([...before])) wrong.push(`${name}: ${id}\n  expected ${JSON.stringify([...before])}\n  got      ${JSON.stringify([...after])}`);
      }
    }
    expect(wrong).toEqual([]);
    expect(pressed).toBeGreaterThan(200);
  }, 120_000);
});
