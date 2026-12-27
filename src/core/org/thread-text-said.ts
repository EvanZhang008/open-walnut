/**
 * Step `old_texts`: a first post or an answer that no message says gets its own (2026-12-27, the user's rule: every message of the
 * node is one stored message with its own id and status). Both were stored as words alone before replies were kept
 * (thread-unrecorded.ts tells which, and whether he has read them), and only an act of his on such a card filed them.
 *
 * The message is made as a write makes it: the text to the letter, its own time, session and writer, under his message or the first
 * post it stands on, the answer it was. One text kept under several of his messages is one message, under the newest, naming the
 * others. It is read only where a mark of his own says so: his mark on it, his Acknowledge or his close of the card. Nothing he sees
 * changes with it: each other message's status, the thread's, how many he has to read, and which of his questions wait.
 *
 * What is not sure is left as it is, and named with why. A question that waits over such a text is the chief of them: often it only waits
 * because no write has filed the answer yet, and the next write of the node does (thread-requests-replies.ts fileReplies); a message
 * that says it answers nothing would leave him waiting for good.
 *
 * `copiesApart` lists what is left of two copies of one message that say other words: what thread-one-wording.ts puts right at
 * every read. Ids and lengths, never a word. Pure.
 */
import { answerMark } from './answer-mark.js';
import { isRaw, repliesIn, storedReplies, withHeads, type Raw } from './thread-one-shape.js';
import type { ReadBy } from './thread-one-shape-once.js';
import { newestWords } from './thread-one-wording.js';
import { answerReply, FIRST_ROUND, isPointerThread, isTold, oldAnswerSays, openerReply, requestKey, type RequestFields, type RequestThread } from './thread-requests.js';
import { Edit } from './thread-requests-edit.js';
import { messageStatus, status5Of, statusItemsOf, type Status5Thread } from './thread-status5.js';
import { says, standsIn } from './thread-text-stands.js';
import { unrecordedOf, type Unrecorded } from './thread-unrecorded.js';
import { hisOpener } from './thread-view.js';
import { newReplyId, type OrgThread } from './threads-model.js';

/** `opener`, or his message's id: where the text stands. */
export interface TextPut { reply: string; under: string; unread: boolean; open: boolean; characters: number; /** Counted unread this many times before, once for each message of his it stood under. */ was: number }
/**
 * `question_waits`: his question there reads as waiting. `read_without_mark`: it reads as read by what came after it (words of his, an act on a
 * later message, the node's word that a newer one took its place), by no mark of its own. `no_number`: his message has none yet, the next write
 * of the node gives it one and files the text. `on_an_act`, `letter`: words under a press of his or under his answer to a letter.
 */
export interface TextLeft { under: string; why: 'question_waits' | 'read_without_mark' | 'would_change_more' | 'no_number' | 'on_an_act' | 'letter'; length: number }
export interface TextsSaid { made: Raw; put: TextPut[]; left: TextLeft[] }

type Slot = Parameters<typeof answerReply>[0];
type His = OrgThread['messages'][number] & RequestFields & { answer?: Slot };
const OPENER = 'opener', NONE: ReadonlySet<string> = new Set();
const closedByHim = (t: OrgThread): boolean => t.closed?.by === 'human';
const opened = ({ closed: _closed, ...t }: Raw): Raw => t;

export function textsSaid(kept: Raw, read: ReadBy, now: number): TextsSaid {
  const t = read(kept), out: TextsSaid = { made: kept, put: [], left: [] };
  if (!t || isPointerThread(t)) return out;
  out.left.push(...outside(kept, t));
  // What only his own close of the card read is unread again when that close is undone (thread-ack-undo.ts), as every message it read is.
  const shut = closedByHim(t) ? new Set(unrecordedOf(read(opened(kept)) as unknown as RequestThread).filter((u) => !u.read).map((u) => u.under)) : NONE;
  const leave = (gs: readonly Unrecorded[][], why: TextLeft['why']): void => { out.left.push(...gs.flat().map((u) => ({ under: u.under, why, length: u.text.length }))); };
  // One text at one time is one message.
  const groups = new Map<string, Unrecorded[]>();
  for (const u of unrecordedOf(t as unknown as RequestThread)) { const key = `${u.at} ${u.text}`; groups.set(key, [...(groups.get(key) ?? []), u]); }
  if (!groups.size) return out;
  const waits = new Set(seen(kept, read, now).waits), sure: Unrecorded[][] = [];
  for (const g of groups.values()) {
    if (g.some((u) => waits.has(u.under))) leave([g], 'question_waits');
    else if (g.some((u) => u.read && !markedRead(t, u))) leave([g], 'read_without_mark');
    else sure.push(g);
  }
  /** Files `gs` when nothing he sees changes with it. */
  const files = (gs: readonly Unrecorded[][]): boolean => {
    let made = out.made;
    const put = gs.flatMap((g): TextPut[] => {
      const to = place(made, read(made)!, g, shut);
      if (!to) return [];
      made = to.made;
      return [{ reply: to.ref, under: g.at(-1)!.under, unread: !g[0]!.read, open: !t.closed, characters: to.characters, was: g.filter((u) => !u.read).length }];
    });
    if (put.length < gs.length || !unmoved(seen(out.made, read, now), seen(made, read, now), gs)) return false;
    out.made = made; out.put.push(...put);
    return true;
  };
  // Together first: of two that say the same at two times, one filed alone would speak for the other. Then each by itself, till none is left that can be.
  let todo = sure;
  while (todo.length && !files(todo)) {
    const left = todo.filter((g) => !files([g]));
    if (left.length === todo.length) { leave(left, 'would_change_more'); break; }
    todo = left;
  }
  return out;
}

/** A mark of his own says he read `u`: on his message or the first post, his Acknowledge or his close of the card since; or the words only tell, and ask nothing of him. */
function markedRead(t: OrgThread, u: Unrecorded): boolean {
  if (closedByHim(t) || (t.ackedAt ?? '') >= u.at) return true;
  if (u.under === OPENER) return (t as { entriesRead?: { opener?: string } }).entriesRead?.opener === u.at;
  const m = t.messages.find((x) => x.id === u.under) as (His & { readAt?: string }) | undefined;
  return (m?.readAt ?? '') >= u.at || (!!m?.answer && isTold(oldAnswerSays(m.answer)));
}

/** `kept` with the text of `g` as a message where a write puts it. */
function place(kept: Raw, t: OrgThread, g: readonly Unrecorded[], shut: ReadonlySet<string>): { made: Raw; ref: string; characters: number } | null {
  const { under, at, read } = g.at(-1)!, e = new Edit(t), post = under === OPENER, on = (post ? e.opener : e.msgs.find((m) => m.id === under)) as His | undefined;
  const slot = (post ? on : on?.answer) as Slot | undefined, key = on?.req === undefined ? undefined : requestKey(on.req, on.reqNode), head = key && e.head(key);
  if (!slot || !key || !head) return null;
  const round = e.round(key, FIRST_ROUND), its = new Set(g.map((u) => u.under));
  const others = [...new Set((e.msgs as His[]).filter((m) => its.has(m.id) && (m.reqNode ?? '') === (on!.reqNode ?? '')).map((m) => m.req!))].filter((no) => no !== on!.req);
  // What its own words say is read (they only tell) needs no mark of his.
  const his = read && (post || !isTold(oldAnswerSays(slot))), n = typeof kept.nextN === 'number' && !post ? kept.nextN : undefined;
  const { name: _first, ...said } = post ? openerReply(slot, round, his) : answerReply(slot, round, his, (on as { readAt?: string }).readAt);
  const reply: Raw = {
    // The first post's own id and number are on the post.
    ...said, name: `${round}${head.next()}`, ...(post ? {} : { id: newReplyId(`${t.id}|${under}|${at}`) }), ...(n === undefined ? {} : { n }),
    ...(his && shut.has(under) ? { acted: { at: t.closed!.at, how: 'close' } } : {}), ...(others.length ? { for: others } : {}), placed: true,
  };
  let done = false;
  const made = withHeads(kept, (h) => {
    const here = post ? h === kept.opener : its.has(String(h.id)) && isRaw(h.answer);
    if (!here) return h;
    const filed = post ? h : { ...h, answerFiled: answerMark(h.answer as unknown as Slot) };
    if (done || (!post && h.id !== under)) return filed;
    done = true;
    return { ...filed, replies: [...(Array.isArray(h.replies) ? h.replies as unknown[] : []), reply] };
  });
  return done ? { made: { ...made, ...(n === undefined ? {} : { nextN: n + 1 }) }, ref: String(reply.id ?? (kept.opener as Raw).id ?? OPENER), characters: String(reply.text).length } : null;
}

/** What he sees of a thread: the word of each message and of the thread, how many he has not read, which questions of his wait, also when a closed one is opened again, and its texts with no message. */
interface Seen { words: Record<string, string>; thread: string; unread: number; waits: readonly string[]; texts: Set<string> }
function seen(kept: Raw, read: ReadBy, now: number): Seen {
  const t = read(kept) as unknown as Status5Thread, s = status5Of(t, now), open = kept.closed ? status5Of(read(opened(kept)) as unknown as Status5Thread, now) : s;
  return { words: { ...s.messages, ...s.ended }, thread: s.thread, unread: statusItemsOf(t).filter((x) => x.item.author === 'node' && messageStatus(x.item, now) === 'read').length, waits: open.unanswered ?? [], texts: new Set(unrecordedOf(t).map((u) => u.under)) };
}
/** `is` says all that `was` said, and only the texts of `gs` have a message now. */
function unmoved(was: Seen, is: Seen, gs: ReadonlyArray<readonly Unrecorded[]>): boolean {
  const mine = new Set(gs.flat().map((u) => u.under)), twice = gs.reduce((n, g) => n + Math.max(0, g.filter((u) => !u.read).length - 1), 0);
  // One text under two messages of his was counted for each. A summary he has not read that says it again is not read by it (`summary_reply` first).
  return is.unread === was.unread - twice && is.thread === was.thread && is.waits.join() === was.waits.join() && Object.entries(was.words).every(([id, w]) => is.words[id] === w) && [...was.texts].every((u) => is.texts.has(u) !== mine.has(u));
}

/** The texts with no message this step has no place for: under a message of his with no number, a press of his, or his answer to a letter. */
function outside(kept: Raw, t: OrgThread): TextLeft[] {
  const said = storedReplies(kept).map((r) => String(r.text)), alone = (text: string | undefined): text is string => !!text?.trim() && !said.some((x) => standsIn(text, x) || says(text, x));
  const post = t.opener as (NonNullable<OrgThread['opener']> & RequestFields) | undefined;
  return [
    ...(post && post.req === undefined && !hisOpener(post) && alone(post.text) ? [{ under: OPENER, why: 'no_number' as const, length: post.text.length }] : []),
    ...(t.messages as His[]).flatMap((m): TextLeft[] => ((m.req === undefined || m.via === 'letter') && alone(m.answer?.text) ? [{ under: m.id, why: m.via === 'letter' ? 'letter' : m.reactsTo ? 'on_an_act' : 'no_number', length: m.answer!.text.length }] : [])),
  ];
}

/** A place where one of two copies of a message says otherwise than a reader is given (`drawn`): `what` the first post, the answer kept on his message, a reply, or the summary; the lengths are the same where only its mark or its time is put right. */
export interface CopyApart { at: string; what: 'first_post' | 'answer' | 'reply' | 'summary'; stored: number; drawn: number }
export function copiesApart(t: OrgThread): CopyApart[] {
  const now = newestWords(t) as unknown as Raw, was = t as unknown as Raw, len = (x: unknown): number => String(x ?? '').length;
  if (now === was) return [];
  const heads = (x: Raw): Raw[] => [...(isRaw(x.opener) ? [x.opener] : []), ...x.messages as Raw[]], textOf = (h: Raw): unknown => (h.answer as Raw | undefined)?.text;
  const out = heads(now).flatMap((h, i): CopyApart[] => {
    const o = heads(was)[i]!, id = o === was.opener ? OPENER : String(h.id);
    return [
      ...(h.text !== o.text ? [{ at: id, what: 'first_post' as const, stored: len(o.text), drawn: len(h.text) }] : []),
      ...(textOf(h) !== textOf(o) ? [{ at: id, what: 'answer' as const, stored: len(textOf(o)), drawn: len(textOf(h)) }] : []),
      ...repliesIn(h).flatMap((r, k) => { const x = repliesIn(o)[k]!; return r.text !== x.text || r.from !== x.from ? [{ at: String(r.id ?? `${id} ${String(r.name)}`), what: 'reply' as const, stored: len(x.text), drawn: len(r.text) }] : []; }),
    ];
  });
  return [...out, ...(now.reply !== was.reply || now.replyAt !== was.replyAt ? [{ at: 'description', what: 'summary' as const, stored: len(was.reply), drawn: len(now.reply) }] : [])];
}
