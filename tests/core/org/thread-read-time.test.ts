/**
 * What marks a node's words read, by record: a reply typed on a card reads what that card had drawn when the reply was
 * sent, however short the time or long the words; words typed in the chat read nothing until the agent names them or the
 * reader acknowledges, so that an answer nobody looked at is never marked read. A new writer of the read
 * mark fails here until it says how it decides. Invented garden data.
 */
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { drawnTo } from '../../../src/core/org/request-replied.js';
import { replyKeyOf } from '../../../src/core/org/thread-reply-view.js';
import { settleVerdict } from '../../../src/core/org/thread-settle.js';
import * as model from '../../../src/core/org/threads-model.js';
import { cardView, exchangesOf, hasThreadNews, joinedNoteUnread, shownToHim, summaryUnread } from '../../../src/core/org/thread-view.js';
import { named } from '../../../src/core/org/which-message-name.js';

const T0 = Date.UTC(2026, 10, 21, 21, 0, 0);
const at = (sec: number) => new Date(T0 + sec * 1000).toISOString();
const by = 'task:lead' as const;
const LONG = 'The soil of the long bed is too wet to dig today. '.repeat(40).trim();

type T = model.OrgThread;
const fileOf = (...threads: Array<Partial<T>>): model.ThreadsFile => ({ version: 1, taskId: 'lead', threads: threads.map((t) => named({
  id: 'th-aaaaaa', title: 'The long bed', state: 'answered', createdAt: at(0), updatedAt: at(10), by, messages: [], ...t }) as T) });
const asked = (more: object = {}): T['messages'][number] => ({ id: 'tm-aaaaaa', at: at(0), text: 'How is the long bed?', via: 'chat', answer: { text: LONG, at: at(10) }, ...more });
const SUMMARY = { reply: 'The fence along the beds is painted.', replyAt: at(12), reply_by: by };
const onCard = (f: model.ThreadsFile, sec: number, more: object = {}) =>
  model.fileMessage(f, { threadId: 'th-aaaaaa', text: 'And the south bed?', via: 'follow-up', at: at(sec), messageId: 'tm-bbbbbb', ...more }).thread;
const inChat = (f: model.ThreadsFile, sec: number, more: object = {}) =>
  model.fileMessage(f, { threadId: 'th-aaaaaa', text: 'And the south bed?', via: 'chat', at: at(sec), messageId: 'tm-bbbbbb', ...more });
/** What of it he has read: his message's answer, the first post, the summary. */
const reads = (t: T) => ({ answer: exchangesOf(t).find((x) => x.answer)?.known, opener: exchangesOf(t).find((x) => x.opener)?.known, summary: !summaryUnread(t) });

describe('his reply typed on a card', () => {
  const whole = () => fileOf({ opener: { text: LONG, at: at(1), from: 'task', by }, messages: [asked()], ...SUMMARY });

  it('a second after a long answer it had drawn: all of it is read, by marks of their own', () => {
    const f = whole(), t = onCard(f, 13, { drewTo: drawnTo(f.threads[0]!) });
    expect(reads(t)).toEqual({ answer: true, opener: true, summary: true });
    expect([t.messages[0]!.readAt, t.entriesRead, t.known]).toEqual([at(12), { opener: at(1), description: at(12) }, { through: 'tm-aaaaaa', at: at(12), by: 'human' }]);
    expect(hasThreadNews(t)).toBe(false);
  });

  it('what came after his card was drawn stays his to read, however long he took', () => {
    const t = onCard(whole(), 3600, { drewTo: at(5) });
    expect(reads(t)).toEqual({ answer: false, opener: true, summary: false });
    expect([t.messages[0]!.readAt, t.known]).toEqual([undefined, undefined]);
    expect(cardView(t, undefined, { reply: true }).entries!.map((e) => e.text)).toEqual([LONG, SUMMARY.reply]);
    // An answer from before it, filed late, came after it all the same.
    const late = fileOf({ messages: [asked({ answer: { text: LONG, at: at(10), filedAt: at(90) } })] });
    expect(reads(onCard(late, 3600, { drewTo: at(60) })).answer).toBe(false);
    expect(reads(onCard(late, 3600, { drewTo: at(90) })).answer).toBe(true);
  });

  it('a client that does not say how far its card went: what was filed when his words came', () => {
    expect(reads(onCard(whole(), 13))).toEqual({ answer: true, opener: true, summary: true });
    expect(reads(onCard(whole(), 11))).toEqual({ answer: true, opener: true, summary: false });
    expect(reads(onCard(fileOf({ messages: [asked({ answer: { text: 'Dug.', at: at(10), filedAt: at(90) } })] }), 60)).answer).toBe(false);
    // Held on the way, so it may have been an older card: read only when it says how far that one went.
    expect(reads(onCard(whole(), 60, { notLive: true }))).toEqual({ answer: false, opener: false, summary: false });
    expect(reads(onCard(whole(), 60, { notLive: true, drewTo: at(10) }))).toEqual({ answer: true, opener: true, summary: false });
  });

  it('what he put aside until later is not read by it', () => {
    const until = at(9000), aside = (text: string, sec: number) => [{ name: 'A1', id: 'rp-000000000001', from: 'answer', kind: 'answer', at: at(sec), filedAt: at(sec), text, snoozed: { until, at: at(20), by: 'human' } }] as never;
    expect(reads(onCard(fileOf({ messages: [asked({ req: 1, round: 'A', replies: aside(LONG, 10) })], ...SUMMARY }), 60))).toMatchObject({ answer: false, summary: true });
    const summary = onCard(fileOf({ messages: [asked({ req: 1, round: 'A', replies: aside(SUMMARY.reply, 12) })], ...SUMMARY }), 60);
    expect(reads(summary)).toMatchObject({ answer: true, summary: false });
    expect(reads(onCard(fileOf({ opener: { text: LONG, at: at(1), from: 'task', by, snoozed: { until, at: at(20), by: 'human' } } as never, messages: [asked()] }), 60))).toMatchObject({ answer: true, opener: false });
  });

  it('what a merge brought after his card was drawn stays his to read', () => {
    const f = fileOf({ messages: [asked({ mergedFrom: 'th-cccccc', mergedAt: at(100) })] });
    expect(drawnTo(f.threads[0]!)).toBe(at(100));
    expect(reads(onCard(f, 200, { drewTo: at(12) })).answer).toBe(false);
    expect(reads(onCard(f, 200, { drewTo: at(100) })).answer).toBe(true);
    expect(reads(onCard(f, 50)).answer).toBe(false);
  });

  it('ends an older mark on the card with a mark on each answer that one read', () => {
    const f = fileOf({ known: { through: 'tm-aaaaaa', at: at(20), by }, messages: [asked(), { id: 'tm-cccccc', at: at(30), text: 'And the gate?', via: 'chat', answer: { text: 'Oiled.', at: at(50) } }] });
    const t = onCard(f, 60, { drewTo: at(40) });
    expect(exchangesOf(t).map((x) => x.known)).toEqual([true, false, false]);
  });

  it('a later known mark of his own keeps its time, and no other time is given him', () => {
    const own = (sec: number) => onCard(fileOf({ messages: [asked()], known: { through: 'tm-aaaaaa', at: at(sec), by: 'human' }, reactedAt: at(sec) }), 60, { drewTo: at(12) }).known;
    expect(own(30)).toEqual({ through: 'tm-aaaaaa', at: at(30), by: 'human' });
    expect(own(11)).toEqual({ through: 'tm-aaaaaa', at: at(12), by: 'human' });
    // How far he had read by an earlier act on the card is no known mark.
    expect(onCard(fileOf({ messages: [asked()], reactedAt: at(40) }), 60, { drewTo: at(12) }).known).toEqual({ through: 'tm-aaaaaa', at: at(12), by: 'human' });
  });

  it('is no reaction to what he put aside, nor to what a merge brought after his card was drawn: no agent marks that known', () => {
    const until = at(9000), aside = [{ name: 'A1', id: 'rp-000000000001', from: 'answer', kind: 'answer', at: at(10), filedAt: at(10), text: LONG, snoozed: { until, at: at(20), by: 'human' } }] as never;
    const known = (more: object, act: object, patch: object = {}) => { const f = fileOf({ messages: [asked(more)] }), said = model.fileMessage(f, { threadId: 'th-aaaaaa', text: 'And the south bed?', via: 'follow-up', at: at(60), messageId: 'tm-bbbbbb', ...act } as never); return model.updateThread(said.file, 'th-aaaaaa', { known: 'all', ...patch }, by, at(700)).thread.messages[0]!.readAt; };
    expect(known({}, { drewTo: at(12) })).toBe(at(12));
    expect(() => known({ req: 1, round: 'A', replies: aside }, { drewTo: at(12) })).toThrow(/has not replied on its card/);
    expect(() => known({ req: 1, round: 'A', replies: aside }, { via: 'chat' }, { user_words: 'And the south bed?' })).toThrow(/has not replied on its card/);
    const brought = { mergedFrom: 'th-cccccc', mergedAt: at(50) };
    expect(() => known(brought, { drewTo: at(12) })).toThrow(/has not replied on its card/);
    expect(known(brought, { drewTo: at(50) })).toBe(at(50));
  });

  it('settles a card whose summary he read, and none whose summary came after his card was drawn', () => {
    const f = fileOf({ messages: [asked()], ...SUMMARY }), verdict = (t: T) => settleVerdict(t, { ...f, threads: [t] }, { now: T0 + 7200_000 });
    const done = (t: T): T => ({ ...t, state: 'answered', messages: t.messages.map((m) => (m.answer ? m : { ...m, answer: { text: 'Dug.', at: at(70) }, readAt: at(80) })) });
    expect(verdict(done(onCard(f, 60, { drewTo: at(12) })))).toMatchObject({ closes: true });
    expect(verdict(done(onCard(f, 60, { drewTo: at(10) })))).toMatchObject({ closes: false });
  });
});

describe('his words typed in the chat', () => {
  it('read nothing on the thread they are filed in, minutes later and whatever they say', () => {
    for (const text of ['And the south bed?', 'Ok, thanks.']) {
      const f = fileOf({ opener: { text: LONG, at: at(1), from: 'task', by }, messages: [asked()], ...SUMMARY }), t = inChat(f, 600, { text }).thread;
      expect(reads(t), text).toEqual({ answer: false, opener: false, summary: false });
      expect(t.reactedAt, text).toBeUndefined();
      expect(shownToHim({ ...t, state: 'answered' }, new Set(), Date.parse(at(601)))).toBe(true);
    }
  });

  it('let the agent mark an answer known only when it names them, and it was filed before them', () => {
    const known = (sec: number, more: object = {}, on: object = {}) => model.updateThread(inChat(fileOf({ messages: [asked()] }), sec, on).file, 'th-aaaaaa', { known: 'all', ...more }, by, at(700)).thread.messages[0]!.readAt;
    expect(() => known(600)).toThrow(/has not replied on its card/);
    expect(known(600, { user_words: 'And the south bed?' })).toBe(at(600));
    expect(() => known(9, { user_words: 'And the south bed?' })).toThrow(/has not replied on its card/);
    expect(known(11, { user_words: 'And the south bed?' })).toBe(at(11));
    // On another thread of the node too: he goes on from one answer in words about another subject.
    expect(known(600, { user_words: 'And the south bed?' }, { threadId: undefined, newThreadId: 'th-bbbbbb' })).toBe(at(600));
    // One the session was shown and names with its line.
    const f = inChat(fileOf({ messages: [asked()] }), 600).file;
    expect(model.updateThread(f, 'th-aaaaaa', { known: 'all' }, by, at(700), undefined, { line: true, hisAt: at(600) }).thread.messages[0]!.readAt).toBe(at(600));
  });

  it('are his own and typed in the chat: words of another task, or on another card, let no agent mark an answer known', () => {
    const quoted = (more: object) => model.updateThread(fileOf({ messages: [asked()] }, { id: 'th-bbbbbb', messages: [{ id: 'tm-dddddd', at: at(600), text: 'Please paint the van blue.', via: 'chat', ...more }] }), 'th-aaaaaa', { known: 'all', user_words: 'Please paint the van blue.' }, by, at(700)).thread.messages[0]!.readAt;
    expect(quoted({})).toBe(at(600));
    expect(() => quoted({ via: 'follow-up' })).toThrow(/has not replied on its card/);
    expect(() => quoted({ delivery: { state: 'delivered', by: 'task:other', at: at(600) } })).toThrow(/has not replied on its card/);
  });

  it('a reply on another card is no reaction to this one', () => {
    const f = fileOf({ messages: [asked()] }, { id: 'th-bbbbbb', messages: [asked({ id: 'tm-dddddd' })] });
    const other = model.fileMessage(f, { threadId: 'th-bbbbbb', text: 'Good.', via: 'follow-up', at: at(600), messageId: 'tm-bbbbbb' }).file;
    expect(() => model.updateThread(other, 'th-aaaaaa', { known: 'all' }, by, at(601))).toThrow(/has not replied on its card/);
    expect(model.updateThread(other, 'th-bbbbbb', { known: 'tm-dddddd' }, by, at(601)).thread.messages[0]!.readAt).toBe(at(600));
  });
});

describe('the marks', () => {
  it('his Acknowledge of the card reads its summary, and none written after it', () => {
    const t = fileOf({ ...SUMMARY, reactedAt: at(20), ackedAt: at(20) }).threads[0]!;
    expect(summaryUnread(t)).toBe(false);
    expect(summaryUnread({ ...t, reply: 'The gate is painted too.', replyAt: at(30) })).toBe(true);
  });

  it('a later message of his with no mark beside it reads nothing: an older card is read by its marks alone', () => {
    const t = fileOf({ opener: { text: 'Oiled.', at: at(1), from: 'task', by }, reactedAt: at(900), messages: [asked(), { id: 'tm-bbbbbb', at: at(900), text: 'And then?', via: 'follow-up' }], ...SUMMARY }).threads[0]!;
    expect(reads(t)).toEqual({ answer: false, opener: false, summary: false });
    expect(reads({ ...t, messages: [{ ...t.messages[0]!, readAt: at(900) }, t.messages[1]!], entriesRead: { opener: at(1), description: at(12) } })).toEqual({ answer: true, opener: true, summary: true });
  });

  it('a note a merge put under a summary is read with the summary\'s own mark', () => {
    const reply = `The gate is oiled.\n\n**Earlier on this card:** ${LONG}`;
    const t = fileOf({ messages: [asked({ answer: { text: 'The gate is oiled.', at: at(10) }, readAt: at(11) })], reply, replyAt: at(12), reply_by: by }).threads[0]!;
    const brought = { ...t, replyJoined: { key: replyKeyOf(reply), at: at(30) } } as T;
    expect(joinedNoteUnread(brought)).toBe(true);
    expect(joinedNoteUnread(onCard(fileOf(brought), 60, { drewTo: at(12) }))).toBe(true);
    expect(joinedNoteUnread(onCard(fileOf(brought), 60, { drewTo: at(30) }))).toBe(false);
  });

  it('his own Acknowledge, known and close read at once', () => {
    const own = model.updateThread(fileOf({ messages: [asked()] }), 'th-aaaaaa', { known: 'all' }, 'human', at(11));
    expect(own.thread.messages[0]!.readAt).toBe(at(11));
    const closed = model.updateThread(fileOf({ messages: [asked()] }), 'th-aaaaaa', { close: 'acked' }, 'human', at(11));
    expect(closed.thread.closed).toMatchObject({ how: 'acked', by: 'human' });
  });

  it('every writer of a thread message\'s read mark is one of the reviewed ones', () => {
    // A new place that sets readAt must decide it by record and join this list.
    const src = fs.readFileSync('src/core/org/threads-model.ts', 'utf8');
    const writers: string[] = [];
    const lines = src.split('\n');
    let fn = '';
    for (const line of lines) {
      const m = /^(?:export )?function (\w+)/.exec(line);
      if (m) fn = m[1]!;
      if (/readAt:\s|\{ readAt \}/.test(line)) writers.push(fn);
    }
    // markSeen: the settled rule's seen time, judged there (thread-settle.ts settleVerdict).
    // knownAsReceipts: what an old known mark says already, copied to the answers it covers.
    expect([...new Set(writers)].sort()).toEqual(['knownAsReceipts', 'markSeen', 'mergeMovedCopy', 'recordReaction', 'updateThread'].sort());
    expect(src).toMatch(/m\.answer && !heldForHisAct\(m\.answer\) && had\(m\.answer, joinedCardAt\(m\)\)/);
    // thread-answer-ack.ts: his own Acknowledge of one answer (threads_reply_is_card), a pure rule the
    // store and the web's drawing share: his act needs no time (as his Acknowledge of the card), and a
    // known mark from before read times is copied to the answers it covered, as preserveReaction does.
    // Holding words he acknowledged are read as of their own time, never the click's, so a result
    // filed after the click with the turn's earlier end is unread again.
    // "Their own time" is when he could first see them (thread-view.ts seenFrom: a late end's words
    // are filed after the time they carry).
    // ackAsMarks: his Acknowledge of a whole card as marks on the answers it covered, as they move to another card.
    const ack = fs.readFileSync('src/core/org/thread-answer-ack.ts', 'utf8');
    expect(ack.match(/\breadAt:\s[^,}]+/g)?.map((w) => w.trim())).toEqual(['readAt: markAt', 'readAt: t.known!.at ?? seenFrom(m.answer)', 'readAt: read']);
    expect(ack).toMatch(/const markAt = isInterim\(x\) \? seenFrom\(x\.answer\) : at;/);
    // thread-ack-undo.ts: a mark that made a reply unread, set or taken back. It judges no new read: it puts back the time
    // the message had before the mark, and as a mark reopens a card he closed, what he did not bring back keeps the time of
    // his own act on it (tests/core/org/thread-settle-ratchet.test.ts lists the same two).
    const undo = fs.readFileSync('src/core/org/thread-ack-undo.ts', 'utf8');
    expect(undo.match(/.*\breadAt:\s[^,}]+/g)?.map((w) => w.trim())).toEqual([
      expect.stringMatching(/const at = readAt\(m\);.*\{ \.\.\.bare, readAt: at$/),
      expect.stringMatching(/const at = read\.get\(m\.id\); return at && !m\.readAt \? \{ \.\.\.m, readAt: at$/),
    ]);
    // thread-one-of-two.ts: of one answer stored twice, the read time his message had goes with his act onto the message that stays.
    const two = fs.readFileSync('src/core/org/thread-one-of-two.ts', 'utf8');
    expect(two.match(/.*\breadAt:\s[^,}]+/g)?.map((w) => w.trim())).toEqual([
      expect.stringMatching(/as === gone && gone\.r\.acted && gone\.head\.readAt && !h\.readAt \? \{ readAt: gone\.head\.readAt$/),
    ]);
    // thread-chat-answers.ts: an answer he read in the chat, filed by hand: his message holds the read time its reply holds.
    const chat = fs.readFileSync('src/core/org/thread-chat-answers.ts', 'utf8');
    expect(chat.match(/.*\breadAt:\s[^,}]+/g)?.map((w) => w.trim())).toEqual([expect.stringMatching(/marks && isRaw\(put\.acted\) \? \{ readAt: put\.acted\.at$/)]);
    // thread-requests-replies.ts placedUnder: a reply put under the message it answers, by hand: the time he read its words goes with their copy, never over a time that message has.
    const placed = fs.readFileSync('src/core/org/thread-requests-replies.ts', 'utf8');
    expect(placed.match(/.*\breadAt:\s[^,}]+/g)?.map((w) => w.trim())).toEqual([expect.stringMatching(/slot\.readAt && !e\.msgs\[i\]!\.readAt \? \{ readAt: slot\.readAt$/)]);
    // thread-placed-list.ts: leaves the read time out of what it compares before and after that move, and writes none.
    expect(fs.readFileSync('src/core/org/thread-placed-list.ts', 'utf8').match(/\breadAt:\s[^,}]+/g)).toEqual(['readAt: _r']);
    // thread-old-reads.ts: the one change of older cards, by the guess of before, for his messages from before this version ran alone.
    expect(fs.readFileSync('src/core/org/thread-old-reads.ts', 'utf8').match(/\breadAt:\s[^,}]+/g)?.map((w) => w.trim())).toEqual(['readAt: ReadonlyMap<string', 'readAt: at', 'readAt: on', 'readAt: new Map(is.messages.flatMap((m): Array<[string']);
    // thread-put-back.ts: an answer on a card a repair put back is over at that time, by the same writer (withReads); when he had read it before is kept in the card's record.
    expect(fs.readFileSync('src/core/org/thread-put-back.ts', 'utf8').match(/\breadAt:\s[^,}]+/g)).toEqual(['readAt: ReadonlyMap<string']);
    const reviewed = new Set(['thread-put-back.ts', 'thread-old-reads.ts', 'threads-model.ts', 'thread-answer-ack.ts', 'thread-ack-undo.ts', 'thread-one-of-two.ts', 'thread-chat-answers.ts', 'thread-requests-replies.ts', 'thread-placed-list.ts']);
    for (const other of fs.readdirSync('src/core/org').filter((f) => f.endsWith('.ts') && !reviewed.has(f))) {
      const text = fs.readFileSync(`src/core/org/${other}`, 'utf8');
      expect(/\breadAt:\s/.test(text), `${other} writes a thread read mark`).toBe(false);
    }
  });
});
