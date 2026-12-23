/**
 * What the coming conversion to one stored record per message would do to a thread, told in counts
 * only. Nothing here is drawn or stored: one-record-look-run.ts runs it over the store once and keeps
 * the counts, so a loss shows before the conversion is let near the store.
 *
 * Today a card draws a thread from several fields (its first post, an answer slot under his message,
 * the summary, the decision's own fields); after it, from one ordered list: his messages and the
 * node's as `replies` hold them, each once (`threadItems`). `converting` is the conversion itself, as it
 * will run: its three rules are at `converted`.
 *
 * A report holds ids, numbers, and for what does not add up the field, kind, size and time beside the
 * nearest text (`reason`), NEVER a word of a thread
 * (tests/core/org/one-record-look.test.ts searches the report and the log for them). Pure.
 */
import type { OrgThread, ThreadsFile } from './threads-model.js';
import { withRequests, type NumberMarks } from './thread-requests-write.js';
import { actSettlesDecision, answerKind, answerMark, answerReply, higherKind, isPointerThread, openerReply, replyPlace, requestKey, splitRequestKey, validReplies, type ThreadReply } from './thread-requests.js';
import { THREAD_DESCRIPTION_MAX } from './threads-model-facts.js';
import { Edit } from './thread-requests-edit.js';
import { SAME_REPLY_MS } from './thread-requests-replies.js';
import { cardView, exchangesOf, inOneRead, summaryAt } from './thread-view.js';
import { cardSeenOf } from './thread-answer-ack.js';
import { decisionEntryOf } from './choice-reads.js';
import { descriptionOf, earlierNoteOf, splitEarlier } from './thread-reply-view.js';
import { isOpenerCopy } from './thread-message-fields.js';

/** One thread's numbers, before and after. */
export interface LookRow {
  thread: string;
  node: string;
  messages: [number, number];
  unread: [number, number];
  decisions: [number, number];
  /** Unread before and read after, though he never read those words: must be none. */
  gone: number;
  /** Read before and unread after: must be none. */
  back: number;
  /** Two records of one thing in its list, before and after: after, none. */
  twice: [number, number];
  /** The same words said again later, under another question: two messages. */
  again: number;
  /** First posts made one with the decision the same write stored, and those of them he had not read. */
  joined: number;
  joinedUnread: number;
  /** Answers only an old field held, now a message of the list. */
  added: number;
  /** Texts said before that no message, question, title or Description holds after: must be none. */
  lost: number;
  /** Messages after whose words nobody said before: must be none. */
  extra: number;
  /** For each of those, what it is and what stands nearest to it (`reason`), and how many: field names, kinds and sizes alone. */
  why?: Record<string, number>;
}

type Opener = NonNullable<OrgThread['opener']> & { replies?: ThreadReply[]; snoozed?: ThreadReply['snoozed'] };
const flat = (s: string): string => s.replace(/\s+/g, ' ').trim();
const keep = (r: ThreadReply, at: string): ThreadReply => ({ ...r, acted: { at, how: 'legacy' } });
/** Words this short say the same thing twice without being one message ("Done."). */
const SAME_WORDS_MIN = 40;

/** A thread that holds a conversation here: never a merge's or a move's pointer. Pure. */
export const looksAt = (t: OrgThread): boolean => !isPointerThread(t) && !t.movedTo && !t.mergedInto;

/** A question of the node nothing has ended, and that is asked of him here now. */
const askStands = (r: ThreadReply, t: OrgThread): boolean => r.kind === 'ask' && !t.closed && !actSettlesDecision(r.acted?.how)
  && (t.state === 'needs' || !(t.askAfterAnswer || t.foldedUnder));

interface Item { message?: { text: string }; reply?: ThreadReply; at: string; item: { kind?: ThreadReply['kind'] }; status: 'read' | 'decide' | 'acknowledged' }
/** The list the card draws after the conversion. */
function threadItems(t: OrgThread, now = 0): Item[] {
  const opener = t.opener as Opener | undefined;
  const out: Item[] = [];
  const from = (rs: unknown): void => {
    for (const r of validReplies(rs)) {
      const post = isOpenerCopy(r);
      const aside = (r.snoozed ?? (post ? opener?.snoozed : undefined))?.until;
      const status = r.kind === 'ask' ? (askStands(r, t) ? 'decide' : 'acknowledged') : r.kind === 'working' || r.acted || (post && opener?.by === 'human') || (aside && Date.parse(aside) > now) ? 'acknowledged' : 'read';
      out.push({ reply: r, at: r.at, item: { kind: r.kind }, status });
    }
  };
  from(opener?.replies);
  for (const m of t.messages) { out.push({ message: { text: m.text }, at: m.at, item: {}, status: 'acknowledged' }); from((m as { replies?: unknown }).replies); }
  // A decision the thread holds with no message of its own: a letter, a Board choice, a task's held ask.
  if (t.state === 'needs' && !t.closed && !out.some((x) => x.status === 'decide')) out.push({ at: t.needsAt ?? '', item: { kind: 'ask' }, status: 'decide' });
  return out;
}

type Card = ReturnType<typeof cardView<OrgThread['messages'][number]>>;
/** Words he has not read, and where today's card has them: under his message, as the first post, or as the node's own news. */
interface Unread { kind: 'exchange' | 'opener' | 'description'; text: string }
/** What the card counts for him today: what its Acknowledge of everything reads, but a decision's own words. */
function unreadNow(t: OrgThread, card: Card): Unread[] {
  const all = card.entries ?? [];
  const asks = t.state === 'needs' ? decisionEntryOf(all, descriptionOf(t)) : null;
  const held = new Set(cardSeenOf({ ...card, entries: [] }).map((x) => x.id));
  return [
    ...all.filter((e) => e !== asks).flatMap((e): Unread[] => [{ kind: e.kind, text: flat(e.text) }, ...(e.previous ? [{ kind: 'description' as const, text: flat(e.previous.text) }] : [])]),
    ...card.waiting.filter((x) => x.answer && x.messages.some((m) => held.has(m.id))).map((x): Unread => ({ kind: 'exchange', text: flat(x.answer!.text) })),
  ];
}
/** The words he read, by today's card. */
const readNow = (t: OrgThread): string[] => exchangesOf(t).flatMap((x) => (x.known ? [flat(x.answer?.text ?? x.opener?.text ?? '')] : []));
/** Two texts are one message's: the same, or one holds the other whole. */
const sameWords = (a: string, b: string): boolean => a === b || (Math.min(a.length, b.length) >= SAME_WORDS_MIN && (a.includes(b) || b.includes(a)));

/**
 * `t` with each question an older rule had ended marked so (its thread had moved on, a later answer had
 * come, or another one was asked), and the one that stands with its choices whole. Each answer slot is
 * marked filed: a slot no message says is filed here (`converted`), never over the reply before it. Pure.
 */
function prepared(t: OrgThread): OrgThread {
  const mark = (rs: ThreadReply[] | undefined) => rs?.map((r, i) => {
    if (r.kind !== 'ask' || actSettlesDecision(r.acted?.how)) return r;
    const over = !!t.closed || !(t.state === 'needs' || r.keptOpen) || (!!r.askId && !!t.askId && r.askId !== t.askId) || rs.slice(i + 1).some((x) => x.kind === 'ask' || x.kind === 'answer');
    if (over) return keep(r, r.acted?.at ?? t.updatedAt);
    return !('choices' in r) && t.options?.length ? { ...r, choices: t.options } : r;
  });
  const opener = t.opener as Opener | undefined;
  return { ...t, messages: t.messages.map((m) => ({ ...m, ...(m.replies?.some((r) => r.kind === 'ask') ? { replies: mark(m.replies) } : {}), ...(m.answer?.text?.trim() ? { answerFiled: answerMark(m.answer) } : {}) })), ...(opener?.replies ? { opener: { ...opener, replies: mark(opener.replies) } } : {}) } as OrgThread;
}

/** A thread after the conversion (`thread`), as it was once numbered (`numbered`), and what was joined, moved to its Description and added between them. */
interface Converted { numbered: OrgThread; thread: OrgThread; joined: number; joinedUnread: number; added: number }

/** Words one field of the thread kept: what a message of the list must say. `key`: the request they are under. */
interface Kept { field: string; key: string | null; text: string; at: string; file: (round: string) => Omit<ThreadReply, 'name'> }
/** A message of the node in the list: where it is stored (`on`: his message's place, -1 the first post), its request, its words in one line (`w`), and every text it stands for (its own, and those joined into it). */
interface Entry { on: number; key: string | null; r: ThreadReply; ms: number; w: string; texts: string[] }
/** When a record was written, and by which session. */
interface Written { r: Pick<ThreadReply, 'at' | 'sid'>; ms: number }

/** Two records are of one write: the same moment, or the same session (or none named) within a turn's two writes. */
const oneWrite = (a: Written, b: Written): boolean =>
  a.r.at === b.r.at || ((a.r.sid === undefined || b.r.sid === undefined || a.r.sid === b.r.sid) && Math.abs(a.ms - b.ms) <= SAME_REPLY_MS);
/** The same words up to where one was cut or reworded. */
const startsSame = (a: string, b: string): boolean => a.length >= SAME_WORDS_MIN && b.length >= SAME_WORDS_MIN && a.slice(0, SAME_WORDS_MIN) === b.slice(0, SAME_WORDS_MIN);

type Head = { req?: number; reqNode?: string; replies?: ThreadReply[] } | undefined;
const keyOf = (h: Head): string | null => (h?.req === undefined ? null : requestKey(h.req, h.reqNode));
/** Where a thread's messages of the node are stored: its first post, then his messages. */
const headsOf = (t: OrgThread): readonly Head[] => [t.opener as Head, ...t.messages as Head[]];
const entriesOf = (t: OrgThread): Entry[] => headsOf(t).flatMap((h, i) => validReplies(h?.replies).map((r) => { const w = flat(r.text); return { on: i - 1, key: keyOf(h), r, ms: Date.parse(r.at), w, texts: [w] }; }));

/** Whether `a` and `b` (a message of the node each, `key` its request) are two records of one thing: see `converted`. */
function oneThing(a: Entry, b: Entry): boolean {
  // One decision asked twice is one; asked anew, another.
  if (a.r.kind === 'ask' && b.r.kind === 'ask' && a.r.at !== b.r.at && !(a.r.askId && a.r.askId === b.r.askId)) return false;
  // A few words ("Done.") said again later are said again.
  const may = oneWrite(a, b) || (a.w.length >= SAME_WORDS_MIN && (a.key === b.key || a.r.from === 'summary' || b.r.from === 'summary'));
  return may && sameWords(a.w, b.w);
}

/** The words each field of `t` keeps, in the order they are filed when no message holds them: earlier notes first, then the first post, the answers, the summary. */
function keptIn(t: OrgThread, under: (m: OrgThread['messages'][number]) => string | null, first: string | null, newest: string | null): Kept[] {
  const out: Kept[] = [];
  const at = summaryAt(t) || t.replyAt || t.updatedAt;
  const { head, note } = splitEarlier(descriptionOf(t) ?? '');
  const by = { ...(t.reply_sid ? { sid: t.reply_sid } : {}), ...(t.reply_host ? { host: t.reply_host } : {}) };
  for (const w of notesOf(note, earlierNoteOf(t))) out.push({ field: 'earlier', key: newest, text: w, at, file: () => ({ at, filedAt: at, kind: 'update', text: w, from: 'summary', acted: { at, how: 'legacy' } }) });
  const o = t.opener as Opener | undefined;
  if (o?.text?.trim()) out.push({ field: 'opener', key: first, text: o.text, at: o.at, file: (round) => openerReply(o, round, false) });
  for (const m of t.messages) if (m.answer?.text?.trim()) out.push({ field: 'answer', key: under(m), text: m.answer.text, at: m.answer.at, file: (round) => answerReply(m.answer!, round, false) });
  const replies = (key: string | null, rs: unknown) => { for (const r of validReplies(rs)) if (r.text.trim()) out.push({ field: 'reply', key, text: r.text, at: r.at, file: () => { const { name: _n, id: _i, replaces: _r, ...rest } = r; return rest; } }); };
  replies(first, o?.replies);
  for (const m of t.messages) replies(under(m), m.replies);
  if (head) out.push({ field: 'summary', key: newest, text: head, at, file: () => ({ at, filedAt: at, kind: t.state === 'answered' ? 'answer' : answerKind({ interim: true, text: head }), text: head, from: 'summary', ...by }) });
  return out;
}
/** The older words a summary carries, each without its head and the mark where it was cut. */
const notesOf = (...notes: (string | undefined)[]): string[] => notes.flatMap((n) => (n ?? '').split(/\n{2,}/)).map((w) => w.replace(/\u2026\s*$/, '').trim()).filter(Boolean);

/**
 * One numbered thread (`t`; `was`: as it was stored) with its list whole, by three rules:
 *
 * - every field's words are a message of the list, unless a message (or the title, the question or the
 *   Description) says them already; a text only cut or reworded in the same write is that message, in
 *   its fuller words;
 * - two records of one thing are one message, the fuller text wins and a decision stays the decision:
 *   one holds the other, and they are of one write, under one request, or one is the summary (the
 *   thread's current word, which repeats what a message says). A first post beside the reply its own
 *   write stored is that reply; its other words go to the Description;
 * - unread is what today's card counts as unread (`card`): that card is the judge, so a mark an older
 *   rule left gives way to it, and words he read under his message stay read when a summary repeats
 *   them. Only his own press stands over it. Words he has not read whose only record is "on it" or a
 *   question that ended become words to read.
 */
function converted(t: OrgThread, was: OrgThread, card: Card): Converted {
  const e = new Edit(t);
  const heads = headsOf(t);
  const list = entriesOf(t);
  const o = t.opener as Opener | undefined;
  const first = keyOf(o as Head);
  let description = t.description;
  let joined = 0;
  let joinedUnread = 0;
  let added = 0;
  const unread = unreadNow(was, card);
  /** `text` in the Description; false: there is no room for it there. */
  const describe = (text: string): boolean => {
    if (flat(description ?? '').includes(flat(text))) return true;
    const next = [description?.trim(), text.trim()].filter(Boolean).join('\n\n');
    if (next.length <= THREAD_DESCRIPTION_MAX) description = next;
    return description === next;
  };
  const post = list.find((x) => isOpenerCopy(x.r));
  // His own first words and the node's reply are two messages, whenever they were stored.
  const beside = o && o.by !== 'human' ? list.find((x) => x !== post && x.r.at === o.at && x.key === first) : undefined;

  // 1. Two records of one thing are one message.
  const join = (into: Entry, from: Entry): void => {
    const [a, b] = [into.r, from.r];
    const base = b.kind === 'ask' && a.kind !== 'ask' ? b : a;
    const longer = from.w.length > into.w.length;
    const own = into.key ? splitRequestKey(into.key) : null; const other = from.key ? splitRequestKey(from.key) : null;
    const answers = [...new Set([...(a.for ?? []), ...(b.for ?? []), ...(own && other && own.node === other.node ? [other.req] : [])])].filter((n) => n !== own?.req);
    const { acted: _a, for: _f, replaces, ...rest } = base;
    into.r = { ...rest, name: a.name, ...(a.id ? { id: a.id } : {}), at: a.at, filedAt: a.filedAt, text: longer ? b.text : a.text, kind: base.kind === 'ask' ? 'ask' : higherKind(a.kind, b.kind), ...(answers.length ? { for: answers } : {}), ...(replaces && replaces !== a.name && replaces !== b.name ? { replaces } : {}), ...(base.kind === 'ask' ? (base.acted ? { acted: base.acted } : {}) : a.acted && b.acted ? { acted: base.acted ?? a.acted } : {}) };
    if (longer) into.w = from.w;
    into.texts.push(...from.texts);
    list.splice(list.indexOf(from), 1);
    joined++;
  };
  /** The first post's words read with the reply its write stored: unread when either is. */
  const withPost = (text: string) => { beside!.texts.push(flat(text)); if (unread.some((u) => u.kind === 'opener')) joinedUnread++; };
  if (post && beside && ([beside.w, flat(beside.r.ask ?? '')].some((w) => w.includes(post.w)) || describe(post.r.text))) {
    withPost(post.r.text);
    list.splice(list.indexOf(post), 1);
    joined++;
  }
  for (let i = 0; i < list.length; i++) for (let k = i + 1; k < list.length; k++) {
    if (oneThing(list[i]!, list[k]!)) join(list[i]!, list[k--]!);
  }

  // 2. Every field's words are a message.
  const asks = list.flatMap((x) => (x.r.ask ? [flat(x.r.ask)] : []));
  const says = (w: string): boolean => list.some((x) => x.w.includes(w)) || asks.some((x) => x.includes(w)) || flat(description ?? '').includes(w) || flat(t.title ?? '').includes(w);
  const byId = new Map(t.messages.map((m) => [m.id, keyOf(m as Head)]));
  for (const k of keptIn(was, (m) => byId.get(m.id) ?? null, first, e.latest())) {
    const w = flat(k.text);
    if (k.field === 'opener' && beside && !post && describe(k.text)) { withPost(k.text); continue; }
    if (says(w)) continue;
    const cut = list.find((x) => startsSame(x.w, w) && oneWrite(x, { r: k, ms: Date.parse(k.at) }) && (k.key === null || x.key === k.key));
    if (cut) { cut.texts.push(w); if (w.length > cut.w.length) { cut.r = { ...cut.r, text: k.text }; cut.w = w; } continue; }
    const key = k.key ?? e.latest();
    if (!key) continue;
    const round = e.round(key, 'A');
    const place = list.filter((x) => x.key === key).reduce((n, x) => Math.max(n, replyPlace(x.r.name)), 0) + 1;
    const on = key === first ? -1 : t.messages.findIndex((m) => keyOf(m as Head) === key);
    list.push({ on: list.find((x) => x.key === key)?.on ?? on, key, r: { ...k.file(round), name: `${round}${place}` } as ThreadReply, ms: Date.parse(k.at), w, texts: [w] });
    added++;
  }

  // 3. Unread as today's card counts it.
  const known = unread.some((u) => u.kind === 'description') ? readNow(was) : [];
  const counts = ({ r, texts }: Entry): boolean => texts.some((text) => {
    if (isOpenerCopy(r) && unread.some((u) => u.kind === 'opener')) return true;
    if (unread.some((u) => u.kind !== 'description' && sameWords(u.text, text))) return true;
    return unread.some((u) => u.kind === 'description' && sameWords(u.text, text)) && (r.from === 'summary' || !known.some((w) => sameWords(w, text)));
  });
  const standing = new Set(unread.length ? list.filter((x) => x.r.kind === 'ask' && askStands(x.r, t)) : []);
  for (const x of list) {
    const { r } = x;
    if (standing.has(x) || (r.acted && r.acted.how !== 'legacy' && r.kind !== 'ask')) continue;
    if (unread.length && counts(x)) {
      // The one unread record of these words says nothing for him: as words to read.
      const silent = r.kind === 'working' || r.kind === 'ask';
      if (silent && list.some((y) => y !== x && y.r.kind !== 'working' && y.r.kind !== 'ask' && counts(y))) continue;
      const { acted: _acted, ...open } = r;
      x.r = silent ? { ...open, kind: 'update' } : open;
    } else if (!r.acted && r.kind !== 'ask') x.r = keep(r, r.filedAt ?? r.at);
  }

  heads.forEach((h, i) => {
    const now = list.filter((x) => x.on === i - 1).map((x) => x.r);
    const before = validReplies(h?.replies);
    if (now.length === before.length && now.every((r, k) => r === before[k])) return;
    if (i === 0) e.setOpener({ replies: now }); else e.setMessage(i - 1, { replies: now });
  });
  if (description !== t.description) e.setThread({ description });
  return { numbered: t, thread: e.changed ? e.t : t, joined, joinedUnread, added };
}

export interface LookOpts { node: string; marks: NumberMarks; at: string; /** The replies several threads of the node hold (thread-view.ts sharedAnswers). */ shared: ReadonlySet<string> }
/** What the conversion makes of one stored thread, and the node's next numbers after it. Pure. */
export function converting(t: OrgThread, { shared, ...o }: LookOpts): Converted & { marks: NumberMarks } {
  const file = (x: OrgThread): ThreadsFile => ({ version: 1, taskId: o.node, threads: [x] } as ThreadsFile);
  const marked = file(prepared(t));
  const first = withRequests(marked, marked, o);
  const c = inOneRead(() => converted(first.file.threads[0]!, t, cardView(t, shared, { reply: true }) as Card));
  if (!c.added) return { ...c, marks: first.marks };
  // A message filed just now gets its number and id.
  const last = withRequests(first.file, file(c.thread), { ...o, marks: first.marks });
  return { ...c, thread: last.file.threads[0]!, marks: last.marks };
}

/** Words as the report tells them, never themselves: which field or message has them, and what the reasons ask. */
interface Told { what: string; text: string; at: string }
const told = (r: ThreadReply): Told => ({ what: `${r.kind} from ${r.from}`, text: flat(r.text), at: r.at });

/** Every text the thread's own fields say today; one answer under several of his messages is one. */
function saidNow(t: OrgThread): Told[] {
  const out: Told[] = [];
  const say = (what: string, text: string | undefined, at = '') => { const w = flat(text ?? ''); if (w && !out.some((x) => x.text === w && x.what === what)) out.push({ what, text: w, at }); };
  for (const m of t.messages) say('message', m.text, m.at);
  for (const k of keptIn(t, () => null, null, null)) say(k.field, k.text, k.at);
  for (const h of headsOf(t)) for (const r of validReplies(h?.replies)) say('question', r.ask, r.at);
  say('description', t.description);
  // A question on a thread that waits on nothing is one that ended: its card does not draw it today either.
  if (t.state === 'needs') say('question', t.ask, t.needsAt);
  return out;
}

/** What was said before and is nowhere after, whole or inside longer words, and what is there after that nobody said. Pure. */
export function wordsLostAndExtra<T extends { text: string }>(before: readonly T[], after: { messages: readonly T[]; beside: readonly string[] }): { lost: T[]; extra: T[] } {
  const beside = after.beside.map(flat).filter(Boolean);
  const holds = (xs: readonly { text: string }[], w: string) => xs.some((x) => x.text.includes(w));
  return {
    lost: before.filter((x) => !holds(after.messages, x.text) && !beside.some((w) => w.includes(x.text))),
    extra: after.messages.filter((x) => x.text && !holds(before, x.text)),
  };
}

const SIZES = [40, 200, 1000, 2000, 8000, 16_000];
const size = (w: string): string => { const i = SIZES.findIndex((n) => w.length < n); return i < 0 ? 'over' : `<${SIZES[i]}`; };
/** The lengths Walnut cuts a text at, somewhere (a line, a reply, a Description, an answer). */
const CUT_AT: ReadonlySet<number> = new Set([300, 500, 1000, 2000, 4000, 8000, 16_000]);
const cut = (w: string): boolean => CUT_AT.has(w.length) || /\u2026$/.test(w);
/** `x` beside the text of `others` nearest to it (one that starts the same, else the nearest in time), in fixed words and sizes alone. */
function reason(x: Told, others: readonly Told[], t: OrgThread): string {
  const near = [...others].filter((o) => o !== x && o.text).sort((a, b) => Number(b.text.slice(0, 40) === x.text.slice(0, 40)) - Number(a.text.slice(0, 40) === x.text.slice(0, 40)) || Math.abs(Date.parse(a.at) - Date.parse(x.at)) - Math.abs(Date.parse(b.at) - Date.parse(x.at)))[0];
  const o = near && [near.what, size(near.text), near.text.slice(0, 40) === x.text.slice(0, 40) ? 'starts the same' : 'starts otherwise', near.text.includes(x.text) || x.text.includes(near.text) ? 'one holds the other' : 'neither holds', near.at.slice(0, 16) === x.at.slice(0, 16) ? 'same minute' : 'another minute', ...(cut(near.text) ? ['cut'] : [])].join(', ');
  return `${x.what}, ${size(x.text)}${cut(x.text) ? ', cut' : ''}, ${t.closed ? 'closed' : 'open'}; beside ${o ?? 'nothing'}`;
}

/** One thread's numbers, before and after `c`, what the conversion made of it. Pure. */
function rowOf(t: OrgThread, c: Converted, o: LookOpts): LookRow {
  const now = Date.parse(o.at);
  const list = threadItems(c.thread, now);
  const card = cardView(t, o.shared, { reply: true }) as Card;
  const his = list.flatMap((x): Told[] => (x.message ? [{ what: 'message', text: flat(x.message.text), at: x.at }] : []));
  const node = entriesOf(c.thread);
  const said = saidNow(t);
  const after = [...his, ...node.map((x) => told(x.r))];
  const words = wordsLostAndExtra(said, { messages: after, beside: [t.title ?? '', c.thread.description ?? '', ...node.flatMap((x) => (x.r.ask ? [x.r.ask] : [])), t.state === 'needs' ? t.ask ?? '' : ''] });
  const was = t.closed ? [] : unreadNow(t, card);
  const unread = t.closed ? [] : list.filter((x) => x.item.kind !== 'ask' && x.status === 'read').map((x) => flat(x.reply?.text ?? ''));
  const read = readNow(t);
  const within = (w: string, xs: readonly string[]) => xs.some((x) => sameWords(x, w));
  // A first post the reply of its own write stands for is told as joined.
  const gone = was.filter((u) => !(c.joinedUnread && u.kind === 'opener') && !within(u.text, unread) && !within(u.text, read));
  const back = unread.filter((w) => !within(w, was.map((u) => u.text)));
  const pairs = (xs: readonly Entry[], f: (a: Entry, b: Entry) => boolean) => xs.flatMap((b, i) => { const a = xs.slice(0, i).find((x) => f(x, b)); return a ? [[a, b] as const] : []; });
  const again = pairs(node, (a, b) => a.w.length >= SAME_WORDS_MIN && sameWords(a.w, b.w) && !oneThing(a, b));
  const twice = pairs(node, oneThing);
  const why: Record<string, number> = {};
  const because = (what: string, x: Told, others: readonly Told[]) => { const k = `${what}: ${reason(x, others, t)}`; why[k] = (why[k] ?? 0) + 1; };
  for (const x of words.lost) because('lost', x, after);
  for (const x of words.extra) because('extra', x, said);
  for (const u of gone) because('gone', { what: u.kind, text: u.text, at: '' }, after);
  for (const [a, b] of twice) because('twice', told(b.r), [told(a.r)]);
  for (const [a, b] of again) because('again', told(b.r), [told(a.r)]);
  return {
    thread: t.id, node: o.node,
    messages: [threadItems(c.numbered).length, list.length],
    unread: [was.length, unread.length],
    decisions: [t.state === 'needs' && !t.closed ? 1 : 0, !t.closed && list.some((x) => x.item.kind === 'ask' && x.status !== 'acknowledged') ? 1 : 0],
    gone: gone.length, back: back.length,
    twice: [pairs(entriesOf(c.numbered), oneThing).length, twice.length], again: again.length,
    joined: c.joined, joinedUnread: c.joinedUnread, added: c.added,
    lost: words.lost.length, extra: words.extra.length, ...(Object.keys(why).length ? { why } : {}),
  };
}

/** What of a row does not add up, or is worth a look: words gone or new, a thing drawn twice after, a count that moved by more than what was joined and added. Pure. */
export const notable = (r: LookRow): boolean => !!r.lost || !!r.extra || !!r.twice[1] || r.messages[0] + r.added - r.joined !== r.messages[1] || !!r.gone || !!r.back || r.decisions[0] !== r.decisions[1];

/** One thread looked at. `convert`: the conversion (a test hands a broken one). Pure. */
export function lookAtThread(t: OrgThread, o: LookOpts, convert: typeof converting = converting): LookRow {
  return rowOf(t, convert(t, o), o);
}
