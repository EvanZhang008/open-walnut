/**
 * Threads as older releases stored them, read as one stored record per message (thread-status5.ts
 * threadItems): a thread's list alone then says what its card draws and what he has not read. No run
 * over the store: a node's threads are taken up where they are read (thread-one-record-read.ts), and
 * stored so by the node's next write, with a mark on each (OrgThread.listed). For each thread:
 *
 * - it is numbered whole (thread-requests-write.ts), so an answer or a decision kept only in its old
 *   field becomes a message of the list; the node's summary the list does not hold becomes one too;
 * - unread is what the card counted before: his old read marks (`readAt`, `known`, `entriesRead`)
 *   become `acted` on the messages they read, so nothing he read comes back and nothing goes unseen;
 * - a first post and a decision that ONE write stored (the same moment) are one message, the decision.
 *   Words of the post the decision does not say go to the thread's Description.
 *
 * The old fields stay as they are: the release before reads them. This is the only place that compares
 * words: it reads what older releases wrote. Taken up twice, a thread is the same. Pure.
 */
import type { ThreadsFile } from './threads-model.js';
import { withRequests, type NumberMarks } from './thread-requests-write.js';
import { actSettlesDecision, hisOwnAct, answerMark, answerReply, isPointerThread, openerReply, replyPlace, requestKey, splitRequestKey, answerSays, higherSays, sayingNow, isTold, actedOn, type ReplySays } from './thread-requests.js';
import { asWritten, askStands, comparing, correctedIn, decidesNow, holdsDecision, itemStatus, lineOf, notesIn, openingReply, paragraphsOf, replyIn, says, saysDecision, threadItems, unsaid, type WordsKept, validReplies, withTitleAsk, type OrgThread, type ThreadReply } from './one-record-look-parts.js';
import { CUT_MIN, standsIn } from './thread-text-stands.js';
import { holdsWords as holdsParagraphs } from './one-reply.js';
import { CUT_MARK } from './thread-answer-max.js';
import { THREAD_DESCRIPTION_MAX } from './threads-model-facts.js';
import { Edit } from './thread-requests-edit.js';
import { SAME_REPLY_MS } from './thread-requests-replies.js';
import { cardView, exchangesOf, inOneRead, sharedAnswers, summaryAt } from './thread-view.js';
import { cardSeenOf } from './thread-answer-ack.js';
import { unreadReplyOf } from './thread-answer-facts.js';
import { decisionEntryOf } from './choice-reads.js';
import { descriptionOf, EARLIER_LABEL, earlierNoteOf, flat, replyKeyOf, splitEarlier } from './thread-reply-view.js';
import { isOpenerCopy } from './thread-message-fields.js';

type Opener = NonNullable<OrgThread['opener']> & { replies?: ThreadReply[] };
const keep = (r: ThreadReply, at: string): ThreadReply => ({ ...r, acted: { at, how: 'legacy' } });
/** Words this short say the same thing twice without being one message ("Done."). */
export const SAME_WORDS_MIN = 40;
/** A read mark this soon after the words is the write's own, never his reading of them (2026-12-24). */
const WRITE_MS = 2000;

const NESTED_HEAD = new RegExp(`\\n[^\\S\\n]+\\n(${Object.values(EARLIER_LABEL).map((w) => w.replace(/[*:]/g, '\\$&')).join('|')})`, 'g');
/**
 * A text of the node as its new words (`head`) and the older ones it carries under them, each note whole,
 * the newest first. The one place a note is taken off, whatever field holds the text: every text is
 * compared, filed and asked whether he read it by these. One that is a note alone is its own words. Pure.
 */
const newWords = (raw: string): { head: string; notes: string[] } => {
  // A note kept in a note has its head after a line that holds a space (thread-answer-max.ts oneNote).
  const text = raw.replace(NESTED_HEAD, '\n\n$1');
  const notes = notesIn(text);
  const { head } = notes.length ? splitEarlier(text) : { head: text };
  return head ? { head, notes: notes.filter((w) => lineOf(w) !== lineOf(head)) } : { head: text, notes: [] };
};
/** Words of the node on a thread with no message and no first post to be under. Pure. */
const wordsAlone = (t: OrgThread): boolean => isPointerThread(t) && !!t.reply?.trim();
/** A thread that holds a conversation here: never a merge's or a move's pointer. Pure. */
export const speaksHere = (t: OrgThread): boolean => (!isPointerThread(t) || wordsAlone(t)) && !t.movedTo && !t.mergedInto;

export type Card = ReturnType<typeof cardView<OrgThread['messages'][number]>>;
/** Words he has not read, when they were written, and where today's card has them: under his message, as the first post, or as the node's own news. `asks`: they are the decision the thread waits on. `again`: older words the ones at `at` carry under "Earlier on this card". */
export interface Unread { kind: 'exchange' | 'opener' | 'description'; text: string; at: string; asks?: true; again?: true; /** Today's card draws no such words: he never saw them. */ missed?: true; /** One paragraph of these words. */ of?: string }
/** What the card counts for him today: what its Acknowledge of everything reads, and the notes it draws as new under them. */
export function unreadNow(t: OrgThread, card: Card): Unread[] {
  const all = card.entries ?? [];
  const asks = t.state === 'needs' ? decisionEntryOf(all, descriptionOf(t)) : null;
  const held = new Set(cardSeenOf({ ...card, entries: [] }).map((x) => x.id));
  const of = (kind: Unread['kind'], text: string, at: string, more: Partial<Unread> = {}): Unread[] => { const { head, notes } = newWords(text); return [{ kind, text: head, at, ...more }, ...notes.map((w): Unread => ({ kind: 'description', text: w, at, again: true }))]; };
  // The card draws the notes of a text as one, their heads taken off: each is asked of its own.
  const carried = [t.reply, t.replyEarlier, ...headsOf(t).flatMap((h) => [(h as { text?: string } | undefined)?.text, (h as { answer?: { text?: string } } | undefined)?.answer?.text, ...validReplies(h?.replies).map((x) => x.text)])].map((w) => notesIn((w ?? '').replace(NESTED_HEAD, '\n\n$1'))).filter((ns) => ns.length > 1);
  const apart = (note: string): string[] => carried.find((ns) => lineOf(ns.join('\n\n')) === lineOf(note.replace(NESTED_HEAD, ''))) ?? [note];
  const drawn = [
    ...all.flatMap((e) => [...of(e.kind, e.text, e.at, e === asks ? { asks: true } : {}), ...(e.previous ? of('description', e.previous.text, e.previous.at) : []), ...(e.earlier?.trim() ? apart(e.earlier.trim()).filter((w) => lineOf(w) !== lineOf(newWords(e.text).head)).flatMap((w) => of('description', w, e.at, { again: true })) : [])]),
    ...card.waiting.filter((x) => x.answer && x.messages.some((m) => held.has(m.id))).flatMap((x) => of('exchange', x.answer!.text, x.answer!.at)),
  ];
  // One reply filed on two threads is on neither card's list of entries, and each draws it with a key of its own.
  for (const x of exchangesOf(t)) if (x.answer && (x.answer.interim ? unreadReplyOf(x) : !x.known) && !drawn.some((u) => u.at === x.answer!.at && lineOf(u.text) === lineOf(newWords(x.answer!.text).head))) drawn.push(...of('exchange', x.answer.text, x.answer.at));
  // One a write stored by place has his own mark or none: of two updates in a row the older card drew the last alone, so he never saw the one before.
  // Nor any act of his on a message's own answer that today's card keeps in sight as unread, for the Acknowledge of a newer one to read: an
  // earlier summary under the newest he has not read, or one of several messages in a box he has not read (2026-12-24).
  const newest = all.find((e) => e.kind === 'description')?.at;
  const fixed = correctedIn(headsOf(t));
  const beside = t.messages.flatMap((m, i) => {
    const r = validReplies((m as Head)?.replies).filter((x) => !fixed.has(replyIn(m as Head, x.name)) && !isTold(x) && !(x.kind === 'ask' && t.state === 'needs') && x.text.trim()).sort((x, y) => x.at.localeCompare(y.at)).pop();
    // The box his message is in: with others after it, or the next answered one's.
    const among = all.some((e) => e.exchange?.messages.slice(0, -1).some((x) => x.id === m.id));
    if (m.answer?.text.trim() && !among) return [];
    const box = r && !actedOn(r) ? t.messages.slice(i + 1).find((x) => x.answer?.text.trim()) : undefined;
    return r && !actedOn(r) && (among || all.some((e) => e.exchange?.messages.some((x) => x.id === box?.id)) || (r.from === 'summary' && !!newest && r.at <= newest)) ? [r] : [];
  });
  // The answer under his message, with his own mark on it: read, whatever its stored reply says. A mark of the moment it was written is the write's.
  const marked = (h: Head, r: ThreadReply): boolean => { const { answer: a, readAt } = (h ?? {}) as { answer?: { at: string }; readAt?: string }; return a?.at === r.at && !!readAt && Date.parse(readAt) - Date.parse(r.at) > WRITE_MS; };
  const missed = [...headsOf(t).flatMap((h) => validReplies(h?.replies).filter((r) => neverSeen(r) && !fixed.has(replyIn(h, r.name)) && !marked(h, r))), ...beside].filter((r, i, of) => of.indexOf(r) === i && !drawn.some((u) => lineOf(u.text) === lineOf(newWords(r.text).head)));
  return [...drawn, ...missed.flatMap((r) => of('exchange', r.text, r.at, { missed: true }))];
}
/** The words of the node he read, by today's card (his own first words are none). */
const readNow = (t: OrgThread): string[] => exchangesOf(t).flatMap((x) => (x.known && (x.answer || t.opener?.by !== 'human') ? [x.answer?.text ?? x.opener?.text ?? ''] : [])).flatMap((w) => { const { head, notes } = newWords(w); return [head, ...notes]; });
/**
 * The messages of his whose answer only his choice on a decision marked read: an open card's choice wrote
 * its own time as the read time of every other answer in sight (2026-12-12), and he read none of them by it.
 * Not one whose reply has an act of its own, nor the decision's own words. Whether something else says he
 * read it is asked after, as of any answer (`unread`). Pure.
 */
export function readByChoice(t: OrgThread): Set<string> {
  const chosen = new Set(t.closed ? [] : t.messages.flatMap((m) => (m.chose ? [m.at] : [])));
  if (!chosen.size) return new Set();
  const all = headsOf(t).flatMap((h) => validReplies(h?.replies));
  const asked = [t.ask ?? '', ...all.flatMap((r) => (r.kind === 'ask' ? [r.text, r.ask ?? ''] : []))].filter((w) => w.trim());
  const act = (text: string) => all.some((r) => !!actedOn(r) && sameWords(newWords(r.text).head, text));
  return new Set(t.messages.flatMap((m) => {
    if (!m.readAt || !chosen.has(m.readAt) || !m.answer?.text.trim()) return [];
    const { head } = newWords(m.answer.text);
    return act(head) || saysDecision(head, t) || asked.some((w) => holdsWords(w, head) || standsIn(head, w)) ? [] : [m.id];
  }));
}
/** `t` without the read times a choice alone wrote. Pure. */
export function unchosen(t: OrgThread): OrgThread {
  const ids = readByChoice(t);
  return ids.size ? { ...t, messages: t.messages.map((m) => { if (!ids.has(m.id)) return m; const rest = { ...m }; delete rest.readAt; return rest; }) } : t;
}
/** Until then no message of his said which box he replied from (`re`) as the rule below needs it. */
const REPLIES_NAME_A_BOX = '2026-12-11T09:45:14.000Z';
/** From here on the store itself reads by his Reply only what his Reply reads (thread-requests-write.ts), so a mark made since is right. */
const A_REPLY_READS_ONE = '2026-12-24T04:45:00.000Z';
/**
 * The replies of an open thread that only his Reply on another message marked read: a release before
 * stamped all its request held with his words' own time (thread-requests-write.ts saidIn says what a box
 * reads now). Its words are not in the answer he replied to, and an old mark of its own still has it unread:
 * a newer summary than that answer, by the summary's mark; or an answer under another message of his, by
 * that message's. What no old mark tells of (none kept, a summary older than that answer) stays read. Pure.
 */
export function readByReply(t: OrgThread, shared: ReadonlySet<string>): Set<string> {
  const none = new Set<string>();
  if (t.closed || t.listed !== undefined) return none;
  const boxes = t.messages.flatMap((m) => { const own = m.re && !m.reReplies?.length && m.at >= REPLIES_NAME_A_BOX && m.at < A_REPLY_READS_ONE ? t.messages.find((x) => x.id === m.re) : undefined; return own?.answer ? [{ at: m.at, id: own.id, answer: own.answer }] : []; });
  if (!boxes.length) return none;
  const summary = t.entriesRead?.description;
  const unreadUnder = (h: Head): boolean => { const m = h as OrgThread['messages'][number]; return !m.readAt && !exchangesOf(t).some((x) => x.known && x.messages.some((y) => y.id === m.id)); };
  const may = headsOf(t).flatMap((h, i) => validReplies(h?.replies).filter((r) => r.acted?.how === 'reply' && boxes.some((b) => b.at === r.acted!.at && !standsIn(r.text, b.answer.text)
    && (r.from === 'summary' ? r.at > b.answer.at && !!summary && summary < r.at : r.from === 'answer' && i > 0 && (h as { id?: string }).id !== b.id && unreadUnder(h as Head)))));
  if (!may.length) return none;
  const bare = withoutActs(t, new Set(may.map(actedAs)));
  const unread = unreadNow(bare, cardView(bare, shared, { reply: true }) as Card);
  return new Set(may.filter((r) => unread.some((u) => sameWords(u.text, newWords(r.text).head) && (u.at === r.at || r.from === 'summary'))).map(actedAs));
}
const actedAs = (r: ThreadReply): string => `${r.id ?? r.name} ${r.at}`;
function withoutActs(t: OrgThread, of: ReadonlySet<string>): OrgThread {
  const bare = (h: { replies?: ThreadReply[] } | undefined) => (h?.replies?.some((r) => r.acted && of.has(actedAs(r))) ? { replies: h.replies.map((r) => { if (!actedOn(r) || !of.has(actedAs(r))) return r; const { acted: _by, ...rest } = r; return rest as ThreadReply; }) } : {});
  return { ...t, ...(t.opener ? { opener: { ...t.opener, ...bare(t.opener as never) } } : {}), messages: t.messages.map((m) => ({ ...m, ...bare(m as never) })) } as OrgThread;
}
/** `t` with the read marks he made himself alone: none a choice (readByChoice) or a Reply (readByReply) left on another message. Pure. */
export function readByHim(t: OrgThread, shared: ReadonlySet<string>): OrgThread {
  const own = unchosen(t);
  const of = readByReply(own, shared);
  return of.size ? withoutActs(own, of) : own;
}
/** What a text the store cut short holds before its mark; '' for one that is whole, or too short to tell by. */
const cutHead = (part: string): string => { const cut = lineOf(part); const head = cut.endsWith(CUT_MARK) ? cut.slice(0, -1).trimEnd() : ''; return head.length >= SAME_WORDS_MIN ? head : ''; };
/** `part` is `text` cut short: `text` starts with all before the store's cut mark, word for word. */
const cutOf = (part: string, text: string): boolean => { const head = cutHead(part); return !!head && lineOf(text).startsWith(head); };
/** The same, from the start of any paragraph of `text` on. */
const cutIn = (part: string, text: string): boolean => {
  const head = cutHead(part);
  if (!head) return false;
  let at = 0;
  return paragraphsOf(text).some((p) => { const from = at; at += lineOf(p).length + 1; return lineOf(text).startsWith(head, from); });
};
/**
 * `text` says `part`: each of its paragraphs whole, white space alone aside; or `part` is the text, from
 * its start or a paragraph's, cut short. Nothing looser (a part of a sentence, case, marks, links, numbers) is
 * a repeat: what no other text says is kept, never left out by this file.
 */
export const holdsWords = (text: string, part: string): boolean => says(text, part) || cutIn(part, text);
/** The paragraphs of `text` that nothing says (`said`). One cut short is asked for with the paragraphs before its cut: a few words alone tell nothing. */
export function notSaid(text: string, said: (words: string) => boolean): string[] {
  const all = paragraphsOf(text);
  const cut = lineOf(text).endsWith(CUT_MARK) ? all.findIndex((_, i) => said(all.slice(i).join('\n\n'))) : -1;
  return (cut < 0 ? all : all.slice(0, cut)).filter((p) => !said(p));
}
/** Two texts are one message's: the whole of each is the same, white space alone aside, or one is the other cut short. Never for what one holds of the other. */
export const sameWords = (a: string, b: string): boolean => lineOf(a) === lineOf(b) || cutOf(a, b) || cutOf(b, a);
/** The starts of a text and of each of its paragraphs. One that says another (`holdsWords`), or is it cut short, has one of the other's two first (`startsOf(other, 1)`). */
const startOf = (text: string): string => lineOf(text).slice(0, SAME_WORDS_MIN);
const startsOf = (text: string, most?: number): string[] => [text, ...paragraphsOf(text).slice(0, most)].map(startOf);
/** `r` as words he has not read: no act on it, and a question that is over is an update. */
const toRead = ({ acted: _acted, ...r }: ThreadReply): ThreadReply => (r.kind === 'ask' ? { ...r, kind: 'update' } : r);
/** Words he read by a press of his own, and when. */
export interface Pressed { text: string; at: string }
const pressedOf = (r: ThreadReply): Pressed[] => (!!r.acted && hisOwnAct(r.acted.how) && r.acted.at >= r.at ? [{ text: r.text, at: r.acted.at }] : []);
/** He read `u` by a press of his own after it was written. Older words that newer ones carry were written when their own message was. */
export const readByPress = (x: Pick<Entry, 'pressed'>, u: Unread): boolean => x.pressed.some((p) => (holdsWords(p.text, u.text) || standsIn(u.text, p.text)) && (!!u.again || p.at >= u.at));

/**
 * `t` with each question an older rule had ended marked so (its thread had moved on, a later answer had
 * come, or another one was asked), and the one that stands with its choices whole. Each answer slot is
 * marked filed: a slot no message says is filed here (`converted`), never over the reply before it. Pure.
 */
function prepared(t: OrgThread): OrgThread {
  // The question the thread waits on him with stands, whatever was answered after it.
  const waits = (r: ThreadReply): boolean => t.state === 'needs' && (r.askId && t.askId ? r.askId === t.askId : !!t.ask?.trim() && r.ask === t.ask);
  const mark = (rs: ThreadReply[] | undefined) => rs?.map(({ keptOpen, ...r }, i) => {
    if (r.kind !== 'ask' || actSettlesDecision(r.acted?.how)) return r;
    // His reply ended it, whatever it says: the thread left needs (a release before kept it open with a mark, `keptOpen`).
    // One taken up before (OrgThread.listed) has its questions marked by today's rule, but for one that release wrote on since.
    const over = (!!keptOpen && t.state !== 'needs') || t.listed === undefined && (!!t.closed || t.state !== 'needs' || (!!r.askId && !!t.askId && r.askId !== t.askId) || rs.slice(i + 1).some((x) => x.kind === 'ask' || (x.kind === 'answer' && !waits(r))));
    if (over) return keep(r, r.acted?.at ?? t.updatedAt);
    return !('choices' in r) && t.options?.length ? { ...r, choices: t.options } : r;
  });
  const opener = t.opener as Opener | undefined;
  return { ...t, messages: t.messages.map((m) => ({ ...m, ...(m.replies?.some((r) => r.kind === 'ask') ? { replies: mark(m.replies) } : {}), ...(m.answer?.text?.trim() ? { answerFiled: answerMark(m.answer) } : {}) })), ...(opener?.replies ? { opener: { ...opener, replies: mark(opener.replies) } } : {}) } as OrgThread;
}

/** A thread after the conversion (`thread`), as it was once numbered (`numbered`), and what was joined, moved to its Description and added between them. */
export interface Converted { numbered: OrgThread; thread: OrgThread; joined: number;
  /** Of those, replies stored in two under two messages of his (storedInTwo). */
  inTwo: number; joinedUnread: number; added: number; handedKept: number;
  /** Replies moved under the message of his whose answer they are, and those that share a number with another message and that no answer names: they stay. */
  moved: number; unnamed: number;
  /** The first post and the reply its write stored were two: whether they were joined, and whether the post was unread. */
  opening: { joined: boolean; unread: boolean };
  /** Every text each message stands for, by its place. */
  texts: ReadonlyMap<string, readonly string[]> }

/** Words one field of the thread kept: what a message of the list must say. `key`: the request they are under. `on`: his message they answer, when they are its answer. */
interface Kept { field: string; key: string | null; on?: number; text: string; at: string; file: (round: string) => Omit<ThreadReply, 'name'> }
/** A message of the node in the list: where it is stored (`on`: his message's place, -1 the first post), its request, every text it stands for (its own, and those joined into it), and whether they are his own first words (`his`). */
export interface Entry { on: number; key: string | null; r: ThreadReply; ms: number; texts: string[]; /** Those of them he read by a press of his own. */ pressed: Pressed[]; his?: true; /** An older note: no write's own message. */ note?: true; /** The store cut it short at its cap (ThreadAnswer.clipped). */ cut?: true }
/** When a record was written, and by which session. */
interface Written { r: Pick<ThreadReply, 'at' | 'sid'>; ms: number }

/** Two records are of one write: the same moment, or the same session (or none named) within a turn's two writes. */
const oneWrite = (a: Written, b: Written): boolean =>
  a.r.at === b.r.at || ((a.r.sid === undefined || b.r.sid === undefined || a.r.sid === b.r.sid) && Math.abs(a.ms - b.ms) <= SAME_REPLY_MS);

type Head = { req?: number; reqNode?: string; replies?: ThreadReply[] } | undefined;
const keyOf = (h: Head): string | null => (h?.req === undefined ? null : requestKey(h.req, h.reqNode));
/** Where a thread's messages of the node are stored: its first post, then his messages. */
export const headsOf = (t: OrgThread): readonly Head[] => [t.opener as Head, ...t.messages as Head[]];
/** Reply `r`, at his message `on`, is that message's answer as the store cut it at its cap. */
const clippedAt = (t: OrgThread, on: number, r: Pick<ThreadReply, 'at'>): boolean => { const a = t.messages[on]?.answer; return !!a?.clipped && a.at === r.at; };
export const entriesOf = (t: OrgThread): Entry[] => headsOf(t).flatMap((h, i) => validReplies(h?.replies).map((r) => { return { on: i - 1, key: keyOf(h), r, ms: Date.parse(r.at), texts: [r.text], pressed: pressedOf(r), ...(isOpenerCopy(r) && t.opener?.by === 'human' ? { his: true as const } : {}), ...(clippedAt(t, i - 1, r) ? { cut: true as const } : {}) }; }));
/** Stored by place, with words for him and no act of his on them. */
export const neverSeen = (r: ThreadReply): boolean => !!r.placed && !actedOn(r) && !isTold(r) && r.kind !== 'ask' && r.from !== 'opener';
export const placeOf = (x: Pick<Entry, 'on' | 'r'>): string => `${x.on} ${x.r.name}`;

/** What a decision asks beside its words: its question and its choices, each as he read it. */
const askedIn = (r: ThreadReply): string[] => [r.ask ?? '', ...(r.choices ?? r.options ?? []).flatMap((x) => (typeof x === 'string' ? [x] : [x.label, x.detail ?? '']))].map(flat);
/** The decision `b` asks all that `a` does. */
const asksAll = (a: ThreadReply, b: ThreadReply): boolean => { const y = askedIn(b); return askedIn(a).every((w) => !w || y.includes(w)); };

/** Whether `a` and `b` (a message of the node each, `key` its request) are two records of one thing: see `converted`. */
export function oneThing(a: Entry, b: Entry): boolean {
  // His own first words, said again by the node later, are two messages.
  if (a.his || b.his) return false;
  // One decision asked twice is one, by its id, its time or the write both came in (stored twice when that write gave it its lasting id, 2026-12-24); asked anew, or with another question or other choices, another.
  if (a.r.kind === 'ask' && b.r.kind === 'ask' && ((a.r.at !== b.r.at && !(a.r.askId && a.r.askId === b.r.askId) && !(a.r.write && a.r.write === b.r.write)) || !(asksAll(a.r, b.r) || asksAll(b.r, a.r)))) return false;
  // The first post stays the first post: another message is one with it only when it is the very same words, never a decision (withPost).
  if ((isOpenerCopy(a.r) || isOpenerCopy(b.r)) && (lineOf(a.r.text) !== lineOf(b.r.text) || a.r.kind === 'ask' || b.r.kind === 'ask')) return false;
  // A few words ("Done.") said again later, or to another question of his, are said again.
  const may = (oneWrite(a, b) && (a.key === b.key || a.r.at === b.r.at || a.r.text.length >= SAME_WORDS_MIN)) || (a.r.text.length >= SAME_WORDS_MIN && (a.key === b.key || a.r.from === 'summary' || b.r.from === 'summary'));
  return (may && sameWords(a.r.text, b.r.text)) || partWhole(a, b) || oneMoment(a, b) || storedInTwo(a, b);
}

const plain = (r: ThreadReply): boolean => r.kind !== 'ask' && !isTold(r) && !isOpenerCopy(r);
const byOne = (a: ThreadReply, b: ThreadReply): boolean => plain(a) && plain(b) && !!a.sid && a.sid === b.sid;

/**
 * Under one message of his, by one session, neither acted on: one stands in the other as whole sentences,
 * so it is the same reply and the fuller text stays, as a write files it (thread-requests-replies.ts, THE ONE RULE).
 */
const partWhole = ({ on, r: a }: Entry, { on: at, r: b }: Entry): boolean =>
  on === at && byOne(a, b) && !actedOn(a) && !actedOn(b) && (standsIn(a.text, b.text) || standsIn(b.text, a.text));

/**
 * One write stored twice, under one message or once as the summary (which is under none), one text whole in the
 * other: the fuller one is the message. He may have acted on the shorter alone: then they stay two, or his act is lost.
 */
const oneMoment = (a: Entry, b: Entry): boolean => {
  if (!oneWrite(a, b) || !(a.on === b.on || a.r.from === 'summary' || b.r.from === 'summary')) return false;
  const [whole, part] = a.r.text.length >= b.r.text.length ? [a.r, b.r] : [b.r, a.r];
  return standsIn(part.text, whole.text) && (hisOwnAct(whole.acted?.how) || !hisOwnAct(part.acted?.how));
};

/**
 * One reply an older release stored in two, whole under one message of his and in part under another, by one
 * session at one turn's end (2026-12-19, his card that said one reply twice): the one join across his messages
 * no stored name tells. Only answers stored before a write named its place, and never a few words ("Yes, both.").
 */
export const storedInTwo = (a: Entry, b: Entry): boolean => {
  const inIt = (part: Entry, whole: Entry): boolean => part.r.text.length >= CUT_MIN && (standsIn(part.r.text, whole.r.text) || (!!part.cut && holdsParagraphs(whole.r.text, part.r.text, true)));
  return a.on !== b.on && byOne(a.r, b.r) && [a, b].every((x) => x.r.from === 'answer' && !x.r.placed) && Math.abs(a.ms - b.ms) <= SAME_REPLY_MS && (inIt(a, b) || inIt(b, a));
};

/** The words each field of `t` keeps, in the order they are filed when no message holds them: the first post, the answers, the replies, the summary, then the earlier notes. */
export function keptIn(t: OrgThread, under: (m: OrgThread['messages'][number]) => string | null, first: string | null, newest: string | null): Kept[] {
  const out: Kept[] = [];
  const at = summaryAt(t) || t.replyAt || t.updatedAt;
  // One kept whole beside a cut of itself is the summary, whatever its key says: the next write would drop it, its end with it.
  const summary = (t.replyWhole && t.reply && cutOf(t.reply, t.replyWhole) ? t.replyWhole : descriptionOf(t)) ?? '';
  const { head } = newWords(summary);
  const by = { ...(t.reply_by ? { by: t.reply_by } : {}), ...(t.reply_sid ? { sid: t.reply_sid } : {}), ...(t.reply_host ? { host: t.reply_host } : {}) };
  const notes = (key: string | null, when: string, of: readonly string[]): void => { for (const w of of) out.push({ field: 'earlier', key, text: w, at: when, file: () => ({ at: when, filedAt: when, kind: 'update', text: w, from: 'summary', acted: { at: when, how: 'legacy' } }) }); };
  const o = t.opener as Opener | undefined;
  if (o?.text?.trim()) {
    const own = newWords(o.text);
    out.push({ field: 'opener', key: first, text: own.head, at: o.at, file: (round) => ({ ...openerReply(o, round, false), text: own.head }) });
    notes(first, o.at, own.notes);
  }
  for (const [on, m] of t.messages.entries()) if (m.answer?.text?.trim()) {
    const own = newWords(m.answer.text);
    out.push({ field: 'answer', key: under(m), on, text: own.head, at: m.answer.at, file: (round) => ({ ...answerReply(m.answer!, round, false), text: own.head }) });
    notes(under(m), m.answer.at, own.notes);
  }
  const replies = (key: string | null, rs: unknown) => { for (const r of validReplies(rs)) if (r.text.trim()) {
    const own = newWords(r.text);
    notes(key, r.at, own.notes);
    out.push({ field: isOpenerCopy(r) ? 'opener' : 'reply', key, text: own.head, at: r.at, file: () => { const { name: _n, id: _i, replaces: _r, ...rest } = r; return { ...rest, text: own.head }; } });
  } };
  replies(first, o?.replies);
  for (const m of t.messages) replies(under(m), m.replies);
  if (head) out.push({ field: 'summary', key: newest, text: head, at, file: () => ({ at, filedAt: at, ...(t.state === 'answered' ? { kind: 'answer' as const } : t.state === 'needs' ? { kind: 'update' as const } : answerSays({ interim: true, text: head })), text: head, from: 'summary', ...by }) });
  const beside = newWords(earlierNoteOf(t) ?? '');
  // The summary kept whole beside `reply` has its older words apart (reply-earlier.ts): `reply` holds a cut of them too, in its own words.
  notes(newest, at, [...newWords(summary).notes, ...(t.reply && t.reply !== summary ? newWords(t.reply).notes : []), ...(beside.head.trim() ? [beside.head] : []), ...beside.notes]);
  // The older words last: a message that says them is there by then.
  return [...out.filter((k) => k.field !== 'earlier'), ...out.filter((k) => k.field === 'earlier')];
}
/**
 * One numbered thread (`t`; `was`: as it was stored) with its list whole, by four rules, in this order:
 *
 * - a reply stands under the message of his whose own answer it is (the same moment, the same whole
 *   text): older releases stored every reply of a number under its first message. One that no answer
 *   names stays where it is stored: its words alone never move it;
 * - every field's words are a message of the list, unless a message says them already, each paragraph
 *   whole (or, for words he has read, the title, the question or the Description). Of a summary, only
 *   the paragraphs no earlier message says. Two versions of one text are two messages;
 * - two records of one thing are one message, and a decision stays the decision: the whole texts are the
 *   same (or one is the store's own cut of the other), and they are of one write, under one request, or
 *   one is the summary, which repeats what a message says; or, under one message of his, one stands in
 *   the other (`partWhole`), or it was stored in two (`storedInTwo`). A first post beside the reply its own
 *   write stored is that reply; its other words go to the Description;
 * - then each text today's card counts as unread (`unreadNow`) is asked of the one message that stands
 *   for it: that message is unread, and every other one is read, as is all that stood on a thread when
 *   he closed it with Acknowledge. Only his own press after the words
 *   were written stands over it, and words he read under his message stay read when a summary repeats
 *   them. Words whose only record is a question that ended become words to read; one marked `working` stays that.
 */
function* converted(t: OrgThread, was: OrgThread, card: Card, more: readonly Unread[]): Generator<undefined, Converted> {
  const e = new Edit(t);
  const heads = headsOf(t);
  // The note under a message's own words is filed as the message it was.
  const list = entriesOf(t).map((x): Entry => { const { head, notes } = newWords(x.r.text); return head !== x.r.text ? { ...x, r: { ...x.r, text: head }, texts: [head], pressed: x.pressed.flatMap((p) => [head, ...notes].map((text) => ({ ...p, text }))) } : x; });
  const o = t.opener as Opener | undefined;
  const first = keyOf(o as Head);
  let description = t.description;
  let joined = 0;
  let joinedUnread = 0;
  let added = 0;
  let handedKept = 0;
  let inTwo = 0;
  // A thread he closed has nothing left to read, whatever its old marks say.
  const now = was.closed?.by === 'human' ? [] : unreadNow(was, card);
  // A mark taken off (readByHim) leaves nothing read that was unread with it.
  const unread = was.closed?.by === 'human' ? [] : [...now, ...more.filter((u) => !now.some((x) => x.at === u.at && x.kind === u.kind && x.text === u.text))];
  const unreadBy = new Map<string, Unread[]>();
  for (const u of unread) unreadBy.set(startOf(u.text), [...(unreadBy.get(startOf(u.text)) ?? []), u]);
  // Taken up again after a release before wrote it: the messages its list holds stand as they are, and only what that release added is judged.
  const stood = new Set(t.listed === undefined ? [] : list);
  // The messages by how their texts start, so words are looked for in those that may hold them, not in each of hundreds.
  let starts: Map<string, Set<Entry>> | null = null;
  const enter = (x: Entry, to: Map<string, Set<Entry>>): void => { for (const w of [x.r.text, ...x.texts]) for (const k of startsOf(w)) to.set(k, (to.get(k) ?? new Set()).add(x)); };
  const mayHold = (text: string): Set<Entry> => {
    if (!starts) { starts = new Map(); for (const x of list) enter(x, starts); }
    return new Set(startsOf(text, 1).flatMap((k) => [...starts!.get(k) ?? []]));
  };
  const drop = (x: Entry): void => { list.splice(list.indexOf(x), 1); starts = null; };
  const postOf = () => list.find((x) => isOpenerCopy(x.r));
  /** The first post only says the decision the thread waits on: its title, its question, the words the decision holds. */
  const postSaysDecision = (text: string): boolean => saysDecision(text, t, list.flatMap((x) => (x.r.kind === 'ask' && askStands(x.r, t) ? [x.r.text] : [])));
  let moved = 0;
  let unnamed = 0;
  const sharing = new Map<string, number[]>();
  t.messages.forEach((m, i) => { const k = keyOf(m as Head); if (k) sharing.set(k, [...(sharing.get(k) ?? []), i]); });
  for (const x of list) {
    const all = x.key && x.on >= 0 && !x.r.placed ? sharing.get(x.key) ?? [] : [];
    if (all.length < 2) continue;
    const names = all.filter((i) => { const a = t.messages[i]!.answer; return a?.at === x.r.at && lineOf(newWords(a.text).head) === lineOf(x.r.text); });
    if (names.includes(x.on)) continue;
    if (names.length) { x.on = names[names.length - 1]!; moved++; } else unnamed++;
  }
  // The reply the first post's own write stored (thread-one-body.ts openingReply), with no message of his before it.
  const besideOf = () => {
    const near = list.filter((x) => !x.note && !isOpenerCopy(x.r) && x.on === -1 && !t.messages.some((m) => m.at <= (x.r.filedAt ?? x.r.at)));
    const r = o && openingReply({ ...o, replies: near.map((x) => x.r) });
    return r && near.find((x) => x.r === r);
  };
  const opening = { joined: false, unread: false };
  /** His press on a first post that is one with the reply its write stored: that reply's, when he has read it too. */
  let postPress: { on: Entry; acted: ThreadReply['acted'] } | undefined;

  // A question's own words are on the card while it stands; one that ended is not drawn.
  const asks = (): string[] => (t.closed || t.state !== 'needs' ? [] : [t.ask ?? '', ...list.flatMap((x) => (x.r.ask && x.r.kind === 'ask' && askStands(x.r, t) ? [x.r.ask] : []))]).filter((w) => w.trim());

  /** The same words, once marked `working` and once an update. */
  const onIt = new Set<Entry>();
  // Two records of one thing are one message.
  const join = (into: Entry, from: Entry): void => {
    const [a, b] = [into.r, from.r];
    // A decision stays the decision; of one asked twice, the one that asks all, else the later one, is where it stands.
    const base = b.kind === 'ask' && (a.kind !== 'ask' || asksAll(a, b)) ? b : a;
    // The whole text stays, never its cut; of one text, the one with its paragraphs, never the one run together.
    const longer = (lineOf(a.text) === lineOf(b.text) && paragraphsOf(b.text).length > paragraphsOf(a.text).length) || cutOf(a.text, b.text) || (!sameWords(a.text, b.text) && b.text.length > a.text.length);
    const own = into.key ? splitRequestKey(into.key) : null; const other = from.key ? splitRequestKey(from.key) : null;
    const answers = [...new Set([...(a.for ?? []), ...(b.for ?? []), ...(own && other && own.node === other.node ? [other.req] : [])])].filter((n) => n !== own?.req);
    const { acted: _a, for: _f, replaces, ...rest } = base;
    // What only the other says of it (who wrote it, a TL;DR, when he put it aside: never a decision) stays said.
    const { name: _n, id: _i, n: _p, acted: _b, for: _g, replaces: _r, snoozed, ...more } = base === a ? b : a;
    // His last press; one an agent made on his words (`word`) counts only with none of his own.
    const press = [a.acted, b.acted].filter((x) => hisOwnAct(x?.how)).sort((x, y) => Number(!x!.word) - Number(!y!.word) || x!.at.localeCompare(y!.at)).pop();
    // When he pressed on either, a press an earlier join put on a question that was over included.
    const pressAt = press?.at ?? [...into.pressed, ...from.pressed].map((p) => p.at).sort().pop();
    const handedTo = [...new Set([...(a.handedTo ?? []), ...(b.handedTo ?? [])])];
    if (handedTo.length > (base.handedTo?.length ?? 0)) handedKept++;
    // Of a question, his answer stands; one that is over stays over, whatever he pressed on the other; one that waits is never read by the other's.
    // What stood keeps his act, unless the release before wrote more of it.
    const same = stood.has(into) && !longer;
    if (!same) stood.delete(into);
    const act = same ? a.acted : base.kind === 'ask' ? (actSettlesDecision(base.acted?.how) ? (base.acted!.how === 'legacy' && pressAt ? { at: pressAt, how: press && actSettlesDecision(press.how) ? press.how : 'legacy', ...(press?.word ? { word: press.word } : {}) } : base.acted) : (base.acted && press) || base.acted) : press ?? (actedOn(a) && actedOn(b) ? a.acted : undefined);
    const says: ReplySays = base.kind === 'ask' ? { kind: 'ask' } : higherSays(a, b);
    into.r = sayingNow({ ...more, ...(snoozed && base.kind !== 'ask' ? { snoozed } : {}), ...rest, name: a.name, ...(a.id ? { id: a.id } : {}), at: base.kind === 'ask' ? base.at : a.at, filedAt: base.kind === 'ask' ? base.filedAt : a.filedAt, text: longer ? b.text : a.text,  ...(answers.length ? { for: answers } : {}), ...(replaces && replaces !== a.name && replaces !== b.name ? { replaces } : {}), ...(handedTo.length ? { handedTo } : {}), ...(act ? { acted: act } : {}) } as ThreadReply, says);
    if (base === b && base.kind === 'ask') into.ms = from.ms;
    // Stored under two messages of one request, it answers both: it stands under the later one, never leaving that one with no answer.
    // The summary was filed under the newest, not for it: where the answer stands is where it was said.
    const copy = (r: ThreadReply): boolean => r.from === 'summary';
    if (into.key && into.key === from.key) into.on = sameWords(a.text, b.text) || copy(a) === copy(b) ? Math.max(into.on, from.on) : copy(a) ? from.on : into.on;
    into.texts.push(...from.texts);
    into.pressed.push(...from.pressed);
    if (isTold(from.r) && !guessed.has(from)) guessed.delete(into);
    if (onIt.has(from) || (sameWords(a.text, b.text) && a.kind === 'update' && b.kind === 'update' && isTold(a) !== isTold(b))) onIt.add(into);
    drop(from);
    joined++;
  };
  /** The first post is the reply its write stored: read with it, unread when either is; its paragraphs nothing else says go to the Description. False: there is no room for them there, so it stays a message of its own, never cut. */
  const withPost = (beside: Entry, text: string, copy?: ThreadReply): boolean => {
    // Words he has not read never go with a message he has acted on himself.
    if (hisOwnAct(beside.r.acted?.how) && unread.some((u) => u.kind === 'opener')) return false;
    // A paragraph that reply says inside one of its own (its lines run together) is said.
    const rest = paragraphsOf(unsaid(text, [beside.r.text, ...asks(), description ?? '', t.title ?? ''])).filter((p) => !standsIn(p, beside.r.text)).join('\n\n');
    const next = [description?.trim(), rest].filter(Boolean).join('\n\n');
    if (rest && next.length > THREAD_DESCRIPTION_MAX) return false;
    if (rest) description = next;
    beside.texts.push(text);
    starts = null;
    beside.r = { ...(copy?.snoozed && !actedOn(beside.r) ? { snoozed: copy.snoozed } : {}), ...beside.r };
    if (isTold(beside.r)) beside.r = sayingNow(beside.r, { kind: 'update' });
    if (copy?.acted && hisOwnAct(copy.acted.how)) postPress = { on: beside, acted: copy.acted };
    opening.joined = !!copy || !!rest;
    opening.unread = unread.some((u) => u.kind === 'opener');
    if (opening.unread) joinedUnread++;
    return true;
  };

  // 1. Every field's words are a message.
  const said = (k: Kept, whole = k): boolean => {
    // Taken up before, words beside the messages were put there: they are no news.
    const news = t.listed === undefined && !!unreadBy.get(startOf(whole.text))?.some((u) => sameWords(u.text, whole.text));
    // The same few words under two questions of his are two answers.
    const here = (x: Entry) => k.text.length >= SAME_WORDS_MIN || !(k.field === 'answer' || k.field === 'reply') || x.key === k.key || x.r.at === k.at;
    const near = [...mayHold(k.text)];
    // The first post's words, moved to the Description by the message its write stored: a note of them is said there.
    const moved = k.field === 'earlier' && near.some((x) => !holdsWords(x.r.text, k.text) && x.texts.some((w) => lineOf(w) === lineOf(k.text)));
    // A part made one with the whole when the thread was taken up is that message's still.
    if (k.text.length >= SAME_WORDS_MIN && list.some((x) => stood.has(x) && standsIn(k.text, x.r.text))) return true;
    return near.some((x) => here(x) && (!x.his || k.field === 'opener' || (k.at === x.r.at && !news)) && holdsWords(x.r.text, k.text)) || asks().some((x) => holdsWords(x, k.text)) || ((!news || moved) && [description ?? '', t.title ?? ''].some((x) => holdsWords(x, k.text)));
  };
  const byId = new Map(t.messages.map((m) => [m.id, keyOf(m as Head)]));
  // A first post or a summary that only says the decision the thread holds is the decision's own words, never a message.
  const copy = o?.text?.trim() && postSaysDecision(o.text) ? postOf() : undefined;
  if (copy) {
    drop(copy);
    joined++;
    if (unread.some((u) => u.kind === 'opener')) joinedUnread++;
  }
  const kept = keptIn(was, (m) => byId.get(m.id) ?? null, first, e.latest());
  const last = new Map<string | null, number>();
  for (const x of list) last.set(x.key, Math.max(last.get(x.key) ?? 0, replyPlace(x.r.name)));
  const unsaidOf = (k: Kept): string[] => notSaid(k.text, (text) => said({ ...k, text }, k));
  // An answer kept under this message of his too, and stored only under another: that one reply answers both (ThreadReply.for).
  const answersToo = (k: Kept): void => {
    if (k.field !== 'answer' || !k.key || k.key === first || k.text.length < SAME_WORDS_MIN) return;
    const saying = [...mayHold(k.text)].filter((x) => !x.his && holdsWords(x.r.text, k.text));
    const own = splitRequestKey(k.key);
    if (saying.some((x) => x.key === k.key || x.r.for?.includes(own.req))) return;
    const there = saying.filter((x) => x.key && x.key !== first && !isTold(x.r) && splitRequestKey(x.key).node === own.node);
    const x = there.find((y) => y.r.at === k.at) ?? there.at(-1);
    if (x) x.r = { ...x.r, for: [...(x.r.for ?? []), own.req].sort((a, b) => a - b) };
  };
  /** Filed from a field of the thread, their kind only guessed. */
  const guessed = new Set<Entry>();
  const file = (k: Kept): void => {
    if (k.field === 'opener' ? postSaysDecision(k.text) : k.field === 'summary' && saysDecision(k.text, t)) return;
    if (k.field === 'opener' && !postOf()) { const beside = besideOf(); if (beside && (beside.texts.includes(k.text) || withPost(beside, k.text))) return; }
    if (said(k)) { answersToo(k); return; }
    // Of a summary, the paragraphs that stand whole in an earlier message of the node, or in one filed from it, are not said again.
    // Of an older note, what no message says: one message, its paragraphs together, as a write files it (thread-requests-replies.ts fileOlder).
    const text = k.field === 'earlier' ? unsaidOf(k).join('\n\n') : k.field === 'summary' ? unsaid(k.text, list.filter((x) => !x.his && (stood.has(x) || x.r.from === 'summary' || x.ms < Date.parse(k.at))).map((x) => x.r.text)) : k.text;
    if (!text.trim()) return;
    const key = k.key ?? e.latest();
    if (!key) return;
    const round = e.round(key, 'A');
    const made = k.file(round);
    // Never a name a joined reply had.
    const place = (last.get(key) ?? 0) + 1;
    last.set(key, place);
    const on = key === first ? -1 : t.messages.findIndex((m) => keyOf(m as Head) === key);
    const x: Entry = { on: (k.key ? k.on : undefined) ?? list.find((x) => x.key === key)?.on ?? on, key, r: { ...made, ...(text === k.text ? {} : { text }), name: `${round}${place}`, ...(k.field === 'opener' && postOf() ? { from: 'summary' } : {}) } as ThreadReply, ms: Date.parse(k.at), texts: [text], pressed: [], ...(k.field === 'earlier' ? { note: true as const } : {}), ...(k.on !== undefined && t.messages[k.on]?.answer?.clipped ? { cut: true as const } : {}) };
    list.push(x);
    guessed.add(x);
    if (starts) enter(x, starts);
    added++;
  };
  yield;
  for (const k of kept) if (k.field !== 'earlier') file(k);
  yield;

  // 2. Two records of one thing are one message: asked again after each join, since the fuller text may hold a third.
  const post = postOf();
  const beside = besideOf();
  if (post && !post.his && beside && !stood.has(post) && withPost(beside, post.r.text, post.r)) {
    drop(post);
    joined++;
  }
  const one = (a: Entry, b: Entry): boolean => !(stood.has(a) && stood.has(b)) && oneThing(a, b);
  const joinAll = (): void => {
    // A join changes only the message that stays: it alone is asked again, of those before it and then of those after it.
    for (let i = 0, grew = false; i < list.length;) {
      const x = list[i]!;
      const before: number = grew ? list.findIndex((y, k) => k < i && one(y, x)) : -1;
      const [into, from]: [Entry, Entry | undefined] = before >= 0 ? [list[before]!, x] : [x, list.find((y, k) => k > i && one(x, y))];
      grew = !!from;
      if (!from) { i++; continue; }
      if (into.on !== from.on && !sameWords(into.r.text, from.r.text)) inTwo++;
      join(into, from);
      if (before >= 0) i = before;
    }
  };
  joinAll();
  yield;
  // The older notes last, against the words of the messages that stay: one is left out only when those hold it, word for word up to where it was cut.
  const notes = kept.filter((k) => k.field === 'earlier');
  // A join puts a whole text in the place of its cut, so what a note was left out for is asked again until nothing is missing.
  // One filed is said from then on: a join keeps all its words, if not as a paragraph of their own.
  const filed = new Set<Kept>();
  for (let had = -1; notes.length && added !== had;) { had = added; for (const k of notes) { const n = added; if (!filed.has(k)) file(k); if (added > n) filed.add(k); } yield; joinAll(); yield; }

  // 3. Unread as today's card counts it, each of its texts once.
  const known = unread.some((u) => u.again) ? readNow(was) : [];
  const waits = list.filter((x) => x.r.kind === 'ask' && askStands(x.r, t));
  // One decision asked again with another question: the last asking of it waits, the one before it is history.
  const standing = new Set(waits.filter((x) => !x.r.askId || !waits.some((y) => y !== x && y.r.askId === x.r.askId && (y.ms > x.ms || (y.ms === x.ms && list.indexOf(y) > list.indexOf(x))))));
  for (const x of waits) if (!standing.has(x) && !stood.has(x)) x.r = keep(x.r, x.r.filedAt ?? x.r.at);
  // A question in words he acknowledged asks nothing more: what the thread says then is his to read.
  const decides = [...standing].some((x) => decidesNow(x.r, t, true)) || holdsDecision(t);
  const questions = asks();
  const open = new Set<Entry>();
  const again: Array<{ u: Unread; x: Entry }> = [];
  const told = new Set<string>();
  const node = list.filter((x) => !x.his);
  // Words no one message says whole are in several, a paragraph each: each is asked of its own, and one he has read is only said again.
  // A cut of them says only their start: the message with the rest is the one he has not read.
  const whole = (u: Unread) => !paragraphsOf(u.text)[1] || node.some((x) => [...x.texts, x.r.text].some((w) => holdsWords(w, u.text)));
  for (const u of unread.flatMap((x) => (whole(x) ? [x] : paragraphsOf(x.text).map((text): Unread => ({ ...x, text, of: x.text }))))) {
    if ((u.asks && decides) || (u.kind !== 'exchange' && saysDecision(u.text, t))) continue;
    // The message that is these words, else one that says them.
    const may = mayHold(u.text);
    const near = node.filter((x) => may.has(x));
    const same = near.filter((x) => x.texts.some((w) => lineOf(w) === lineOf(u.text) || cutOf(u.text, w)));
    const holds = same.length ? same : near.filter((x) => [...x.texts, x.r.text].some((w) => holdsWords(w, u.text)));
    // The decision that waits on him says them: by its words, or a paragraph no message of its own holds by its question.
    if (!holds.length || (u.of && questions.some((w) => holdsWords(w, u.text))) || holds.some((x) => standing.has(x) || stood.has(x))) continue;
    const silent = (x: Entry) => isTold(x.r) || x.r.kind === 'ask';
    const rank = (x: Entry) => (lineOf(x.r.text) === lineOf(u.text) ? 4 : 0) + (x.r.at === u.at ? 2 : 0) + (silent(x) ? 0 : 1);
    const x = holds.reduce((a, b) => (rank(b) > rank(a) || (rank(b) === rank(a) && b.ms > a.ms) ? b : a));
    // He read them by a press of his own; nothing else reads what his card drew unread.
    if (readByPress(x, u)) continue;
    // An older note is drawn in no box of its own: what he read of it elsewhere is only said again there.
    if (u.again && x.r.from !== 'summary' && known.some((w) => holdsWords(w, u.text))) continue;
    // Of words in several messages, one read before is only said again, when another of them is his to read.
    if (u.of && actedOn(x.r) && !x.note) { again.push({ u, x }); continue; }
    // New to him, and one copy of it says the node is on it: no news.
    if (u.missed && onIt.has(x)) continue;
    // Marked `working`: drawn as it is, and never asked of him (2026-12-24, the user: the mark decides only that). One filed just now has no mark, only words his card gave a key.
    if (isTold(x.r)) { if (!guessed.has(x)) continue; x.r = sayingNow(x.r, { kind: 'update' }); }
    open.add(x);
    if (u.of) told.add(u.of);
  }
  for (const { u, x } of again) if (!told.has(u.of!)) open.add(x);
  for (const x of list) {
    const { r } = x;
    if (standing.has(x) || stood.has(x)) continue;
    if (open.has(x)) {
      x.r = toRead(r);
    } else if (!actedOn(r) && r.kind !== 'ask' && !isTold(r)) x.r = postPress?.on === x ? { ...r, acted: postPress.acted } : keep(r, r.filedAt ?? r.at);
  }

  // One that is to read again may be a part of another that is, or hold it.
  for (const x of open) {
    const y = list.includes(x) ? list.find((z) => z !== x && oneThing(x, z)) : undefined;
    if (!y) continue;
    const [into, from] = list.indexOf(x) < list.indexOf(y) ? [x, y] : [y, x];
    join(into, from);
    if (standing.has(y)) standing.add(into); else into.r = toRead(into.r);
  }
  yield;
  // Last, asked of every text the thread held: one no message says any more, now all are joined (as whole sentences too, as a join takes them), is a message of its own, read.
  const joinedAll = list.length;
  for (const k of kept) if (!said(k) && !unsaidOf(k).every((p) => list.some((x) => !x.his && standsIn(p, x.r.text)))) file(k);
  for (const x of list.slice(joinedAll)) if (!actedOn(x.r) && x.r.kind !== 'ask' && !isTold(x.r)) x.r = keep(x.r, x.r.filedAt ?? x.r.at);
  // Two old fields held it: filed twice, it is one.
  if (list.length > joinedAll + 1) joinAll();

  heads.forEach((h, i) => {
    // One filed just now stands where it was written: a question is ended by an answer after it. An older note, before the words that carry it.
    const now = list.filter((x) => x.on === i - 1).sort((a, b) => a.ms - b.ms || Number(!!b.note) - Number(!!a.note)).map((x) => x.r);
    const before = validReplies(h?.replies);
    if (now.length === before.length && now.every((r, k) => r === before[k])) return;
    if (i === 0) e.setOpener({ replies: now }); else e.setMessage(i - 1, { replies: now });
  });
  if (description !== t.description) e.setThread({ description });
  // The release before draws the first post by its own mark: read, as a decision's old words are (thread-one-body.ts askedAgain).
  // One that only says the decision is no message either: the fields an older app reads must not call it unread once he answered.
  if (o && (opening.joined || postSaysDecision(o.text ?? ''))) e.setThread({ entriesRead: { ...t.entriesRead, opener: o.at } });
  return { numbered: t, thread: e.changed ? e.t : t, joined, joinedUnread, added, handedKept, inTwo, moved, unnamed, opening, texts: new Map(list.map((x) => [placeOf(x), x.texts])) };
}

/** A question this release's own write files keeps the words of its choices alone: the thread's, whole, on it. */
function withChoices(t: OrgThread): OrgThread {
  const whole = (h: { replies?: ThreadReply[] } | undefined) => (h?.replies?.some((r) => r.kind === 'ask' && !actedOn(r) && !r.choices && !!r.options?.length) && t.options?.length ? { replies: h.replies.map((r) => (r.kind === 'ask' && !actedOn(r) && !r.choices && r.options?.length ? { ...r, choices: t.options } : r)) } : {});
  return { ...t, ...(t.opener ? { opener: { ...t.opener, ...whole(t.opener as never) } } : {}), messages: t.messages.map((m) => ({ ...m, ...whole(m as never) })) } as OrgThread;
}

export interface OneRecordOpts { node: string; marks: NumberMarks; /** The replies several threads of the node hold (thread-view.ts sharedAnswers). */ shared: ReadonlySet<string> }
/**
 * What the reading makes of one stored thread, and the node's next numbers after it. Nothing in it is
 * from now: the ids and times it gives come from the thread itself, so each load before the thread is
 * written gives the same ones. Pure.
 */
export function converting(t: OrgThread, o: OneRecordOpts): Converted & { marks: NumberMarks } {
  const steps = convertingSteps(t, o);
  for (;;) { const x = steps.next(); if (x.done) return x.value; }
}
/** `steps`, each on its own, over texts made ready once. */
function* inParts<T>(steps: Generator<undefined, T>): Generator<undefined, T> {
  const words: WordsKept = new Map();
  for (;;) { const x = inOneRead(() => comparing(() => steps.next(), words)); if (x.done) return x.value; yield; }
}
/** `converting` in parts, so a thread of hundreds of messages gives way between them; each reads his old marks as they were written, whatever the switches say now. Pure. */
function* convertingSteps(stored: OrgThread, o: OneRecordOpts): ReturnType<typeof convertingOf> {
  const steps = convertingOf(stored, o);
  for (;;) { const x = asWritten(() => steps.next()); if (x.done) return x.value; yield; }
}
function* convertingOf(stored: OrgThread, { shared, ...opts }: OneRecordOpts): Generator<undefined, Converted & { marks: NumberMarks }> {
  const t = readByHim(stored, shared);
  const o = { ...opts, at: t.updatedAt };
  const file = (x: OrgThread): ThreadsFile => ({ version: 1, taskId: o.node, threads: [x] } as ThreadsFile);
  // Words alone become the first post, as the write that opens a thread stores them (thread-one-body.ts).
  const post: Opener | undefined = wordsAlone(t) ? { text: t.reply!, at: t.replyAt ?? t.createdAt, from: 'node', by: t.reply_by ?? `task:${o.node}` } : undefined;
  const marked = file(prepared(post ? { ...t, opener: post } : t));
  const first = withRequests(marked, marked, o);
  yield;
  const card = cardView(t, shared, { reply: true }) as Card;
  yield;
  const numbered = withChoices(first.file.threads[0]!);
  const asked = withTitleAsk(numbered, descriptionOf(t));
  const c = yield* inParts(converted(asked, t, card, t === stored ? [] : unreadNow(stored, cardView(stored, shared, { reply: true }) as Card)));
  if (!c.added && asked === numbered) return { ...c, marks: first.marks };
  yield;
  // A message filed just now gets its number and id; nothing of the others is a change of this moment.
  const made = file(c.thread);
  const last = withRequests(made, made, { ...o, marks: first.marks });
  return { ...c, thread: last.file.threads[0]!, marks: last.marks };
}

/**
 * What the old fields of `t` hold, by times and lengths. A thread stored in the new form keeps it
 * (OrgThread.listed): while the two agree its list is whole, and it is read as it is. A release before
 * writes the old fields and leaves the mark as it was: the thread is then taken up again, from its list.
 */
export function listedMark(t: OrgThread): string {
  const n = (s: string | undefined) => s?.length ?? 0;
  const old = [t.replyAt, n(t.reply), n(t.replyWhole), n(t.replyEarlier), t.opener?.at, n(t.opener?.text), ...t.messages.map((m) => (m.answer ? `${m.answer.at}#${n(m.answer.text)}` : ''))].join('|');
  return replyKeyOf(old)!;
}
/** `t` is read as it is stored: its list is whole, or it holds no conversation. Pure. */
export const listed = (t: OrgThread): boolean => !speaksHere(t) || (t.listed !== undefined && t.listed === listedMark(t));
/** `t` with its mark, for a write that leaves its list whole. Pure. */
export const withListed = (t: OrgThread): OrgThread => (listed(t) ? t : { ...t, listed: listedMark(t) });

/** The numbers after the highest the node's threads hold: a lost marks file never gives one twice. */
function marksAfter(file: ThreadsFile, marks: NumberMarks): NumberMarks {
  let { req, thread } = marks;
  for (const t of file.threads) {
    if (typeof t.tno === 'number') thread = Math.max(thread, t.tno + 1);
    for (const h of headsOf(t)) if (typeof h?.req === 'number' && (!h.reqNode || h.reqNode === file.taskId)) req = Math.max(req, h.req + 1);
  }
  return { req, thread };
}

/** A node's threads one after another, each as it is read (`made`: what the reading did to it, none for one read as it is stored; `undefined`: not done with that thread yet). Pure: the caller sets the pace. */
export function* oneRecordSteps(file: ThreadsFile, marks: NumberMarks): Generator<{ was: OrgThread; thread: OrgThread; made?: Converted; failed?: unknown } | undefined> {
  if (file.threads.every(listed)) { for (const t of file.threads) yield { was: t, thread: t }; return; }
  const shared = sharedAnswers(file.threads);
  let next = marksAfter(file, marks);
  for (const t of file.threads) {
    if (listed(t)) { yield { was: t, thread: t }; continue; }
    let made: ReturnType<typeof converting>;
    // One that cannot be read so (a hand edit) is read as it is stored: it never takes the node's others with it.
    try { made = yield* convertingSteps(t, { node: file.taskId, marks: next, shared }); } catch (failed) { yield { was: t, thread: t, failed }; continue; }
    next = made.marks;
    yield { was: t, thread: withListed(made.thread), made };
  }
}
/** A node's file with every thread on one record: itself when all are. Pure. */
export function oneRecord(file: ThreadsFile, marks: NumberMarks): ThreadsFile {
  const threads = [...oneRecordSteps(file, marks)].flatMap((x) => (x ? [x.thread] : []));
  return threads.some((t, i) => t !== file.threads[i]) ? { ...file, threads } : file;
}
