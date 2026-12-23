/**
 * What the coming conversion to one stored record per message would do to a thread, told in counts
 * only. Nothing here is drawn or stored: one-record-look-run.ts runs it over the store once and keeps
 * the counts, so a loss shows before the conversion is let near the store.
 *
 * Today a card draws a thread from several fields (its first post, an answer slot under his message,
 * the summary, the decision's own fields); after it, from one ordered list: his messages and the
 * node's as `replies` hold them, each once (`listOf`). The conversion numbers a thread whole, files an
 * answer only an old field holds as a reply, turns his old read marks into marks on the replies they
 * read, and makes a first post and a decision that one write stored one message.
 *
 * A report holds ids, numbers and field names, NEVER a word of a thread
 * (tests/core/org/one-record-look.test.ts searches the report and the log for them). Pure.
 */
import type { OrgThread, ThreadsFile } from './threads-model.js';
import { withRequests, type NumberMarks } from './thread-requests-write.js';
import { actSettlesDecision, answerKind, isPointerThread, validReplies, type ThreadReply } from './thread-requests.js';
import { Edit } from './thread-requests-edit.js';
import { fileCarried } from './thread-requests-replies.js';
import { cardView, exchangesOf, summaryAt } from './thread-view.js';
import { boxesOfCard } from './thread-card-boxes.js';
import { cardSeenOf } from './thread-answer-ack.js';
import { decisionEntryOf, decisionWordsOf } from './choice-reads.js';
import { descriptionOf, splitEarlier } from './thread-reply-view.js';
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
  /** Things its card draws twice. */
  twice: [number, number];
  /** First posts made one with the decision the same write stored, and those of them he had not read. */
  joined: number;
  joinedUnread: number;
  /** Answers only an old field held, now a message of the list. */
  added: number;
  /** Words said before that no message, decision or Description holds after; `lostIn`: from which field. */
  lost: number;
  lostIn?: Record<string, number>;
  /** Messages after that nobody said before, or that are there more often than they were said. */
  extra: number;
}

type Said = { field: string; text: string };
type Opener = NonNullable<OrgThread['opener']> & { replies?: ThreadReply[]; snoozed?: ThreadReply['snoozed'] };
const flat = (s: string): string => s.replace(/\s+/g, ' ').trim();
const keep = (r: ThreadReply, at: string): ThreadReply => ({ ...r, acted: { at, how: 'legacy' } });
/** Words this short say the same thing twice without being one message ("Done."). */
const SAME_WORDS_MIN = 40;

/** A thread that holds a conversation here: never a merge's or a move's pointer. Pure. */
export const looksAt = (t: OrgThread): boolean => !isPointerThread(t) && !t.movedTo && !t.mergedInto;

/** A question of the node nothing has ended, and that is asked of him here now. */
const stands = (r: ThreadReply, t: OrgThread): boolean => r.kind === 'ask' && !t.closed && !actSettlesDecision(r.acted?.how)
  && (t.state === 'needs' || !(t.askAfterAnswer || t.foldedUnder));

interface Item { his?: true; text: string; at: string; ask?: string; waits: 'read' | 'decide' | null; post?: true }

/** The list the card draws after the conversion. */
function listOf(t: OrgThread, now: number): Item[] {
  const opener = t.opener as Opener | undefined;
  const out: Item[] = [];
  const from = (rs: unknown): void => {
    for (const r of validReplies(rs)) {
      const post = isOpenerCopy(r);
      const aside = (r.snoozed ?? (post ? opener?.snoozed : undefined))?.until;
      const waits = r.kind === 'ask' ? (stands(r, t) ? 'decide' : null) : r.kind === 'working' || r.acted || (post && opener?.by === 'human') || (aside && Date.parse(aside) > now) ? null : 'read';
      out.push({ text: r.text, at: r.at, waits, ...(r.ask ? { ask: r.ask } : {}), ...(post ? { post } : {}) });
    }
  };
  from(opener?.replies);
  for (const m of t.messages) { out.push({ his: true, text: m.text, at: m.at, waits: null }); from((m as { replies?: unknown }).replies); }
  // A decision the thread holds with no message of its own: a letter, a Board choice, a task's held ask.
  if (t.state === 'needs' && !t.closed && !out.some((x) => x.waits === 'decide')) out.push({ text: '', at: t.needsAt ?? '', waits: 'decide' });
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

/** `t` with each question an older rule had ended marked so. */
function questionsMarked(t: OrgThread): OrgThread {
  const mark = (rs: ThreadReply[] | undefined) => rs?.map((r, i) => {
    if (r.kind !== 'ask' || actSettlesDecision(r.acted?.how)) return r;
    const over = !!t.closed || !(t.state === 'needs' || r.keptOpen) || (!!r.askId && !!t.askId && r.askId !== t.askId) || rs.slice(i + 1).some((x) => x.kind === 'ask' || x.kind === 'answer');
    return over ? keep(r, r.acted?.at ?? t.updatedAt) : r;
  });
  const opener = t.opener as Opener | undefined;
  return { ...t, messages: t.messages.map((m) => (m.replies?.some((r) => r.kind === 'ask') ? { ...m, replies: mark(m.replies) } : m)), ...(opener?.replies ? { opener: { ...opener, replies: mark(opener.replies) } } : {}) } as OrgThread;
}

/** A thread after the conversion (`thread`), as it was once numbered (`numbered`), and what was joined and added between them. */
export interface Converted { numbered: OrgThread; thread: OrgThread; joined: number; joinedUnread: number; added: number }

/**
 * One numbered thread with its one-write pair joined, and unread exactly what today's card counts as
 * unread (`card`): that card is the judge, so a mark an older rule left on a reply gives way to it.
 * Only his own press on a reply stands, and words he read under his message stay read when a summary
 * repeats them.
 */
function converted(t: OrgThread, card: Card): Converted {
  const e = new Edit(t);
  let joined = 0;
  let joinedUnread = 0;
  let added = 0;
  const words = descriptionOf(t)?.trim();
  const key = e.latest();
  const head = key ? e.head(key) : null;
  const held = (w: string) => e.keys().some((k) => e.head(k)?.replies().some((r) => flat(r.text).includes(flat(w))));
  if (words && head && !held(words)) {
    const at = summaryAt(t) || t.replyAt || t.updatedAt;
    fileCarried(head, e.round(key!, 'A'), { at, filedAt: at, kind: t.state === 'answered' ? 'answer' : answerKind({ interim: true, text: words }), text: words, from: 'summary' });
    added++;
  }
  const unread = unreadNow(t, card);
  const known = readNow(t);
  const counts = (r: ThreadReply): boolean => {
    const text = flat(r.text);
    if (isOpenerCopy(r)) return unread.some((u) => u.kind === 'opener');
    if (unread.some((u) => u.kind === 'exchange' && sameWords(u.text, text))) return true;
    return unread.some((u) => u.kind === 'description' && sameWords(u.text, text)) && (r.from === 'summary' || !known.some((w) => sameWords(w, text)));
  };
  const read = (r: ThreadReply): ThreadReply => {
    if (r.kind === 'ask' || (r.acted && r.acted.how !== 'legacy')) return r;
    if (!counts(r)) return r.acted ? r : keep(r, r.filedAt ?? r.at);
    const { acted: _acted, ...open } = r;
    return open;
  };
  if (e.opener?.replies) {
    let replies = e.opener.replies.map(read);
    const post = replies.find(isOpenerCopy);
    const ask = post && replies.find((r) => r.kind === 'ask' && r.at === post.at);
    if (post && ask) {
      replies = replies.filter((r) => r !== post);
      joined++;
      if (!post.acted) joinedUnread++;
      if (![ask.text, ask.ask ?? '', t.description ?? ''].some((w) => flat(w).includes(flat(post.text)))) e.setThread({ description: [t.description?.trim(), post.text.trim()].filter(Boolean).join('\n\n') });
    }
    e.setOpener({ replies });
  }
  e.msgs.forEach((m, i) => {
    if (!m.replies?.length) return;
    e.setMessage(i, { replies: m.replies.map(read) });
  });
  return { numbered: t, thread: e.t, joined, joinedUnread, added };
}

/** What the conversion makes of one stored thread; `shared`: the replies several threads of the node hold (thread-view.ts sharedAnswers). Pure. */
export function converting(t: OrgThread, o: { node: string; marks: NumberMarks; at: string; shared: ReadonlySet<string> }): Converted {
  const one: ThreadsFile = { version: 1, taskId: o.node, threads: [questionsMarked(t)] } as ThreadsFile;
  return converted(withRequests(one, one, { node: o.node, marks: o.marks, at: o.at }).file.threads[0]!, cardView(t, o.shared, { reply: true }) as Card);
}

/** Every word the thread's own fields say today, by field: the same words may stand in several. */
function saidNow(t: OrgThread): Said[] {
  const opener = t.opener as Opener | undefined;
  const out: Said[] = [];
  const say = (field: string, text: string | undefined) => { if (text?.trim()) out.push({ field, text: flat(text) }); };
  const replies = (rs: unknown) => { for (const r of validReplies(rs)) { say('reply', r.text); say('question', r.ask); } };
  say('opener', opener?.text);
  replies(opener?.replies);
  for (const m of t.messages) { say('message', m.text); say('answer', m.answer?.text); replies((m as { replies?: unknown }).replies); }
  const summary = splitEarlier(descriptionOf(t) ?? '');
  say('summary', summary.head);
  // The older words a summary carries at its end, each without its head and the mark where it was cut.
  for (const w of (summary.note ?? '').split(/\n{2,}/)) say('earlier', w.replace(/\u2026\s*$/, ''));
  say('description', t.description);
  // A question on a thread that waits on nothing is one that ended: its card does not draw it today either.
  if (t.state === 'needs') say('question', t.ask);
  return out;
}

const count = (texts: readonly string[]): Map<string, number> => texts.reduce((m, x) => m.set(x, (m.get(x) ?? 0) + 1), new Map<string, number>());

/**
 * What was said before and is nowhere after, and what is there after that nobody said. Words are kept
 * when a message, the decision or the Description holds them, whole or inside longer ones; the same
 * words said twice in one field were said twice. Pure.
 */
export function wordsLostAndExtra(before: readonly Said[], after: { messages: readonly string[]; beside: readonly string[] }): { lost: number; lostIn: Record<string, number>; extra: number } {
  const have = count(after.messages.map(flat).filter(Boolean));
  const beside = after.beside.map(flat).filter(Boolean);
  const said = new Map<string, { field: string; n: number }>();
  for (const field of new Set(before.map((x) => x.field))) {
    for (const [text, n] of count(before.filter((x) => x.field === field).map((x) => x.text))) if (n > (said.get(text)?.n ?? 0)) said.set(text, { field: said.get(text)?.field ?? field, n });
  }
  const lostIn: Record<string, number> = {};
  let lost = 0;
  let extra = 0;
  for (const [text, { field, n }] of said) {
    const gone = n - (have.get(text) ?? 0);
    if (gone <= 0 || beside.some((w) => w.includes(text)) || [...have.keys()].some((w) => w !== text && w.includes(text))) continue;
    lost += gone;
    lostIn[field] = (lostIn[field] ?? 0) + gone;
  }
  for (const [text, n] of have) {
    const was = said.get(text)?.n ?? 0;
    if (was ? n > was : ![...said.keys()].some((w) => w.includes(text))) extra += n - was;
  }
  return { lost, lostIn, extra };
}

/** What a card draws of one thing a second time: the same words in two boxes, or a first post beside the decision the same write stored. Pure. */
function twiceIn(boxes: readonly { text: string; at: string; post?: true; decision?: true }[]): number {
  const words = boxes.map((b) => flat(b.text));
  return boxes.filter((a, i) => words.slice(0, i).some((w, k) => {
    const b = boxes[k]!;
    if ((a.post && b.decision) || (b.post && a.decision)) return a.at === b.at || (!!w && w === words[i]);
    const [short, long] = words[i]!.length < w.length ? [words[i]!, w] : [w, words[i]!];
    return short.length >= SAME_WORDS_MIN && long.includes(short);
  })).length;
}

/** The boxes with the node's words the card draws today. */
function drawnNow(t: OrgThread, card: Card, shared: ReadonlySet<string>, now: number): Parameters<typeof twiceIn>[0] {
  const decides = t.state === 'needs' && !t.closed;
  const b = boxesOfCard(t as Parameters<typeof boxesOfCard>[0], card as Parameters<typeof boxesOfCard>[1], shared, decides, now);
  const boxes: Array<{ text: string; at: string; post?: true; decision?: true }> = [...b.open, ...b.earlier].filter((x) => x.text).map((x) => ({ text: x.text!, at: x.at, ...(x.kind === 'opener' ? { post: true as const } : {}) }));
  if (b.decision) boxes.push({ text: b.decision.text || decisionWordsOf(t, card)?.text || t.ask || '', at: t.needsAt ?? b.decision.at, decision: true });
  return boxes;
}

/** One thread looked at. `convert`: the conversion (a test hands a broken one). Pure. */
export function lookAtThread(t: OrgThread, o: { node: string; marks: NumberMarks; at: string; shared: ReadonlySet<string> }, convert: typeof converting = converting): LookRow {
  const now = Date.parse(o.at);
  const { numbered, thread, joined, joinedUnread, added } = convert(t, o);
  const list = listOf(thread, now);
  const card = cardView(t, o.shared, { reply: true }) as Card;
  const decides = !t.closed && list.some((x) => x.waits === 'decide');
  const was = t.closed ? [] : unreadNow(t, card).map((u) => u.text);
  const unread = t.closed ? [] : list.filter((x) => x.waits === 'read').map((x) => flat(x.text));
  const read = readNow(t);
  const post = joined ? flat(t.opener?.text ?? '') : null;
  const within = (w: string, xs: readonly string[]) => xs.some((x) => sameWords(x, w));
  const words = wordsLostAndExtra(saidNow(t), { messages: list.map((x) => x.text), beside: [thread.description ?? '', ...list.map((x) => x.ask ?? ''), t.state === 'needs' ? t.ask ?? '' : ''] });
  return {
    thread: t.id, node: o.node,
    messages: [listOf(numbered, now).length, list.length],
    unread: [was.length, unread.length],
    decisions: [t.state === 'needs' && !t.closed ? 1 : 0, decides ? 1 : 0],
    gone: was.filter((w) => w !== post && !within(w, unread) && !within(w, read)).length,
    back: unread.filter((w) => !within(w, was)).length,
    twice: [twiceIn(drawnNow(t, card, o.shared, now)), twiceIn(list.filter((x) => !x.his && x.text).map((x) => ({ text: x.text, at: x.at, ...(x.post ? { post: true as const } : {}), ...(x.ask ? { decision: true as const } : {}) })))],
    joined, joinedUnread, added,
    lost: words.lost, ...(words.lost ? { lostIn: words.lostIn } : {}), extra: words.extra,
  };
}

/** What of a row does not add up, or is worth a look: words gone or new, a thing drawn twice after, a count that moved by more than what was joined and added. Pure. */
export const notable = (r: LookRow): boolean => !!r.lost || !!r.extra || !!r.twice[1] || r.messages[0] + r.added - r.joined !== r.messages[1] || !!r.gone || !!r.back || r.decisions[0] !== r.decisions[1];
