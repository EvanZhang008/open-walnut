/**
 * Step `old_texts`: a first post or an answer that no message says gets its own (2026-12-27, the user's rule: every message of the
 * node is one stored message with its own id and status). Both were stored as words alone before replies were kept
 * (thread-unrecorded.ts tells which, and whether he has read them), and only an act of his on such a card filed them.
 *
 * The message is made as a write makes it: the text to the letter, its own time, session and writer, under his message or the first
 * post it stands on, the answer it was. One text kept under several of his messages is one message, under the newest, naming the
 * others; one said under a press of his, which has no number, is of the Request he pressed on, as every write files it
 * (thread-requests-replies.ts fileReplies). It has the status the page shows for it now, by the page's own function: a mark of his own
 * is that mark; what only a later act or later words of his read, and what it says no status of, is kept as read by an old rule (`legacy`), never as an act of his; what a
 * newer message took the place of says so, with that message's time (`done`). Nothing he sees changes with it: each other message's
 * status, the thread's, how many he has to read, and which of his questions wait.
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
import { holdsLines, newestWords } from './thread-one-wording.js';
import { answerReply, FIRST_ROUND, isPointerThread, isTold, oldAnswerSays, openerReply, requestKey, requestOn, type RequestFields, type RequestThread } from './thread-requests.js';
import { Edit } from './thread-requests-edit.js';
import { messageStatus, status5Of, statusItemsOf, type Status5Thread } from './thread-status5.js';
import { CUT_MIN, norm, says, standsIn } from './thread-text-stands.js';
import { unrecordedOf, type Unrecorded } from './thread-unrecorded.js';
import { exchangesOf, hisOpener } from './thread-view.js';
import { newReplyId, type OrgThread } from './threads-model.js';

/** `opener`, or his message's id: where the text stands. */
export interface TextPut { reply: string; under: string; unread: boolean; open: boolean; characters: number; /** Counted unread this many times before, once for each message of his it stood under. */ was: number; /** Read with no mark of his own on it: by what came after it (`rule`), by a newer message that took its place (`newer`), or drawn with no status and counted nowhere, under a press of his (`no_status`). */ by?: 'rule' | 'newer' | 'no_status' }
/**
 * `question_waits`: his question there reads as waiting. `no_number`: his message has none yet, the next write of the node gives it one and
 * files the text. `no_request`: words under a press of his whose Request is not on this thread. `letter`: under his answer to a letter.
 */
export interface TextLeft { under: string; why: 'question_waits' | 'would_change_more' | 'no_number' | 'no_request' | 'letter'; length: number }
export interface TextsSaid { made: Raw; put: TextPut[]; left: TextLeft[] }

/** A text no message says; `silent`: the page draws it with no status, so nothing asks him to read it. */
type Text = Unrecorded & { silent?: true };
type Slot = Parameters<typeof answerReply>[0];
type His = OrgThread['messages'][number] & RequestFields & { answer?: Slot };
/** The answer kept on his message, as an older version stored it. */
const slotOf = (m: His | undefined): Slot | undefined => m?.answer;
const OPENER = 'opener', NONE: ReadonlySet<string> = new Set();
const closedByHim = (t: OrgThread): boolean => t.closed?.by === 'human';
const opened = ({ closed: _closed, ...t }: Raw): Raw => t;

export function textsSaid(kept: Raw, read: ReadBy, now: number): TextsSaid {
  const t = read(kept), out: TextsSaid = { made: kept, put: [], left: [] };
  if (!t || isPointerThread(t)) return out;
  // What only his own close of the card read is unread again when that close is undone (thread-ack-undo.ts), as every message it read is.
  const shut = closedByHim(t) ? new Set(unrecordedOf(read(opened(kept)) as unknown as RequestThread).filter((u) => !u.read).map((u) => u.under)) : NONE;
  const leave = (gs: readonly Text[][], why: TextLeft['why']): void => { out.left.push(...gs.flat().map((u) => ({ under: u.under, why, length: u.text.length }))); };
  // One text at one time is one message.
  const groups = new Map<string, Text[]>();
  for (const u of bare(kept, t)) { const key = `${u.at} ${u.text}`; groups.set(key, [...(groups.get(key) ?? []), u]); }
  const waits = new Set(groups.size ? seen(kept, read, now).waits : []), sure: Text[][] = [];
  for (const g of groups.values()) {
    if (g.some((u) => waits.has(u.under))) leave([g], 'question_waits');
    else sure.push(g);
  }
  /** Files `gs` when nothing he sees changes with it. */
  const files = (gs: readonly Text[][]): boolean => {
    let made = out.made;
    const put = gs.flatMap((g): TextPut[] => {
      const to = place(made, read(made)!, g, shut);
      if (!to) return [];
      made = to.made;
      return [{ reply: to.ref, under: g.at(-1)!.under, unread: !g[0]!.read, open: !t.closed, characters: to.characters, was: g.filter((u) => !u.read).length, ...(g.every((u) => u.silent) ? { by: 'no_status' as const } : g[0]!.newer ? { by: 'newer' as const } : g[0]!.read && !g.some((u) => markedRead(t, u)) ? { by: 'rule' as const } : {}) }];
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
  // One that another's message says now is not without one.
  const is = out.put.length ? read(out.made)! : t, still = out.left.length ? new Set(bare(out.made, is).map((u) => u.under)) : NONE;
  out.left = [...out.left.filter((x) => still.has(x.under)), ...outside(out.made, is)];
  return out;
}

/** A mark of his own says he read `u`: on his message or the first post, his Acknowledge or his close of the card since; or the words only tell, and ask nothing of him. */
function markedRead(t: OrgThread, u: Unrecorded): boolean {
  if (closedByHim(t) || (t.ackedAt ?? '') >= u.at) return true;
  if (u.under === OPENER) return (t as { entriesRead?: { opener?: string } }).entriesRead?.opener === u.at;
  const m = t.messages.find((x) => x.id === u.under) as (His & { readAt?: string }) | undefined;
  const slot = slotOf(m);
  return (m?.readAt ?? '') >= u.at || (!!slot && isTold(oldAnswerSays(slot)));
}

/** `kept` with the text of `g` as a message where a write puts it. */
function place(kept: Raw, t: OrgThread, g: readonly Text[], shut: ReadonlySet<string>): { made: Raw; ref: string; characters: number } | null {
  const { under, at, read, newer } = g.at(-1)!, e = new Edit(t), first = e.opener as unknown as His | undefined, post = under === OPENER, on = (post ? first : e.msgs.find((m) => m.id === under)) as His | undefined;
  const slot = (post ? on : slotOf(on)) as Slot | undefined, key = keyOf(on), head = key && e.head(key);
  // Its own message, or, for a press of his, the newest message of that Request it can be an answer to; none: the first post, when the Request is its own.
  const home = post || on?.req !== undefined ? on : (e.msgs as His[]).filter((m) => m.req !== undefined && keyOf(m) === key && (m.at ?? '') <= at).at(-1) ?? (keyOf(first) === key ? first : undefined);
  if (!slot || !key || !head || !home) return null;
  const round = e.round(key, FIRST_ROUND), its = new Set(g.map((u) => u.under));
  const others = [...new Set((e.msgs as His[]).filter((m) => its.has(m.id) && (m.reqNode ?? '') === (on!.reqNode ?? '')).map((m) => m.req!))].filter((no) => no !== undefined && no !== home.req);
  // What its own words say is read (they only tell) needs no mark of his.
  const his = read && (post || !isTold(oldAnswerSays(slot))), n = typeof kept.nextN === 'number' && !post ? kept.nextN : undefined;
  // The newer message that took its place, as the reply after it that says so has it (thread-unrecorded.ts `newer`).
  const past = newer && head.replies().find((r) => r.at >= at && r.acted?.how === 'done' && (r.acted.in ?? '') > at)?.acted;
  const { name: _first, ...said } = post ? openerReply(slot, round, his) : answerReply(slot, round, his, (on as { readAt?: string }).readAt);
  const reply: Raw = {
    // The first post's own id and number are on the post.
    ...said, name: `${round}${head.next()}`, ...(post ? {} : { id: newReplyId(`${t.id}|${under}|${at}`) }), ...(n === undefined ? {} : { n }),
    ...(past ? { acted: { at: past.at, how: past.how, in: past.in } } : his && shut.has(under) ? { acted: { at: t.closed!.at, how: 'close' } } : {}), ...(others.length ? { for: others } : {}), ...(home === on ? { placed: true } : {}),
  };
  let done = false;
  const made = withHeads(kept, (h) => {
    const filed = h !== kept.opener && its.has(String(h.id)) && slotOf(h as unknown as His) ? { ...h, answerFiled: answerMark(slotOf(h as unknown as His)!) } : h;
    if (done || (home === first ? h !== kept.opener : h.id !== home.id)) return filed;
    done = true;
    return { ...filed, replies: [...(Array.isArray(h.replies) ? h.replies as unknown[] : []), reply] };
  });
  return done ? { made: { ...made, ...(n === undefined ? {} : { nextN: n + 1 }) }, ref: String(reply.id ?? (kept.opener as Raw).id ?? OPENER), characters: String(reply.text).length } : null;
}

/** The Request his message is of: the one it is numbered in, or the one he pressed on. */
const keyOf = (m: His | undefined): string | undefined => { const on = m && requestOn(m); return on ? requestKey(on.req, on.reqNode) : undefined; };
/** The texts of `t` that no message says and this step can file. */
const bare = (kept: Raw, t: OrgThread): Text[] => [...unrecordedOf(t as unknown as RequestThread), ...underPresses(kept, t)];
/**
 * The words said under a press of his that no message says. No count and no status speaks of them (thread-status5.ts unrecordedWords), so none is his to
 * read; the page says "Acknowledged" of one in a box he is through with (thread-view.ts exchangesOf `known`), and of another nothing at all.
 */
function underPresses(kept: Raw, t: OrgThread): Text[] {
  const its = noNumber(kept, t).filter((x) => !x.why), boxes = its.length ? exchangesOf(t as Parameters<typeof exchangesOf>[0]) : [];
  return its.map((u) => ({ ...u, read: true, ...(boxes.find((x) => x.messages.some((y) => y.id === u.under))?.known ? {} : { silent: true as const }) }));
}
/** The answers no message says under a message of his with no number of its own; `why`: this step has no place for it. */
function noNumber(kept: Raw, t: OrgThread): Array<{ under: string; at: string; text: string; why?: 'letter' | 'no_number' | 'no_request' }> {
  const alone = unsaid(kept);
  return (t.messages as His[]).flatMap((m) => {
    const { text, at } = (m.req === undefined || m.via === 'letter' ? slotOf(m) : undefined) ?? { text: '', at: '' };
    if (!alone(text)) return [];
    const why = m.via === 'letter' ? 'letter' as const : !m.reactsTo ? 'no_number' as const : new Edit(t).head(keyOf(m) ?? '') ? undefined : 'no_request' as const;
    return [{ under: m.id, at, text, ...(why ? { why } : {}) }];
  });
}

/** What he sees of a thread: the word of each message and of the thread, how many he has not read, which questions of his wait, also when a closed one is opened again, and its texts with no message. */
interface Seen { words: Record<string, string>; thread: string; unread: number; waits: readonly string[]; texts: Set<string> }
function seen(kept: Raw, read: ReadBy, now: number): Seen {
  const t = read(kept) as unknown as Status5Thread, s = status5Of(t, now), open = kept.closed ? status5Of(read(opened(kept)) as unknown as Status5Thread, now) : s;
  return { words: { ...s.messages, ...s.ended }, thread: s.thread, unread: statusItemsOf(t).filter((x) => x.item.author === 'node' && messageStatus(x.item, now) === 'read').length, waits: open.unanswered ?? [], texts: new Set(unrecordedOf(t).map((u) => u.under)) };
}
/** `is` says all that `was` said, and only the texts of `gs` have a message now. */
function unmoved(was: Seen, is: Seen, gs: ReadonlyArray<readonly Text[]>): boolean {
  const mine = new Set(gs.flat().map((u) => u.under)), twice = gs.reduce((n, g) => n + Math.max(0, g.filter((u) => !u.read).length - 1), 0);
  // One text under two messages of his was counted for each. A summary he has not read that says it again is not read by it (`summary_reply` first).
  return is.unread === was.unread - twice && is.thread === was.thread && is.waits.join() === was.waits.join() && Object.entries(was.words).every(([id, w]) => is.words[id] === w) && [...was.texts].every((u) => is.texts.has(u) !== mine.has(u));
}

/** It has words, and no message of `kept` says them. */
function unsaid(kept: Raw): (text: string | undefined) => text is string {
  const all = storedReplies(kept).map((r) => String(r.text));
  return (text): text is string => !!text?.trim() && !all.some((x) => standsIn(text, x) || says(text, x));
}
/** The texts with no message this step has no place for: under a message of his with no number, a press of his on a Request that is elsewhere, or his answer to a letter. */
function outside(kept: Raw, t: OrgThread): TextLeft[] {
  const alone = unsaid(kept), post = t.opener as (NonNullable<OrgThread['opener']> & RequestFields) | undefined;
  return [
    ...(post && post.req === undefined && !hisOpener(post) && alone(post.text) ? [{ under: OPENER, why: 'no_number' as const, length: post.text.length }] : []),
    ...noNumber(kept, t).flatMap(({ under, text, why }) => (why ? [{ under, why, length: text.length }] : [])),
  ];
}

/**
 * What is unlike in the two copies of one message, `copy` the older one (the first post's text, the answer kept on his message, the card's summary) and
 * `reply` the stored message: only the mark or the time (`mark`), only spaces (`spaces`), one is the other cut short, one holds every line of the other
 * and more, or each has words the other has not (`reworded`: a reader is given the message's own, with the copy's as its earlier note).
 */
export type ApartKind = 'mark' | 'spaces' | 'copy_cut' | 'reply_cut' | 'reply_has_more' | 'copy_has_more' | 'reworded';
/** One message stored in two copies that differ, with their lengths and that of the one text a reader of either is given (`drawn`); `places`: how many stored texts that text is not. */
export interface CopyApart { at: string; copy: 'first_post' | 'answer' | 'summary'; kind: ApartKind; copy_length: number; reply_length: number; drawn: number; places: number }
/** `text` is the beginning of `whole`, with the mark of a cut at its end, wherever it was cut. */
const cutOf = (text: string, whole: string): boolean => { const head = /\u2026$/.test(norm(text)) ? norm(text).slice(0, -1).trimEnd() : ''; return head.length >= CUT_MIN && norm(whole).startsWith(head); };
const kindOf = (copy: string, reply: string): ApartKind => (copy === reply ? 'mark' : norm(copy) === norm(reply) ? 'spaces' : cutOf(copy, reply) ? 'copy_cut' : cutOf(reply, copy) ? 'reply_cut'
  : holdsLines(reply, copy) ? 'reply_has_more' : holdsLines(copy, reply) ? 'copy_has_more' : 'reworded');
export function copiesApart(t: OrgThread): CopyApart[] {
  const now = newestWords(t) as unknown as Raw, was = t as unknown as Raw;
  if (now === was) return [];
  const heads = (x: Raw): Raw[] => [...(isRaw(x.opener) ? [x.opener] : []), ...x.messages as Raw[]], str = (x: unknown): string => String(x ?? '');
  // Every text a reader is given another for, by that other: one message's copies are given one text.
  interface One { at?: string; reply?: string; copy?: string; what?: CopyApart['copy']; places: number }
  const by = new Map<string, One>(), one = (drawn: string): One => by.get(drawn) ?? by.set(drawn, { places: 0 }).get(drawn)!;
  const pairs = heads(now).map((h, i) => ({ h, o: heads(was)[i]! }));
  const answerOf = (h: Raw): unknown => (h.answer as Raw | undefined)?.text;
  for (const { h, o } of pairs) {
    if (o === was.opener && h.text !== o.text) Object.assign(one(str(h.text)), { copy: str(o.text), what: 'first_post' }).places++;
    if (answerOf(h) !== answerOf(o)) Object.assign(one(str(answerOf(h))), { copy: str(answerOf(o)), what: 'answer' }).places++;
    repliesIn(h).forEach((r, k) => { const x = repliesIn(o)[k]!; if (r.text !== x.text || r.from !== x.from) Object.assign(one(str(r.text)), { at: str(r.id ?? `${o === was.opener ? OPENER : str(h.id)} ${str(r.name)}`), reply: str(x.text) }).places++; });
  }
  if (now.reply !== was.reply || now.replyAt !== was.replyAt) { const x = one(str(now.reply)); x.places++; if (x.copy === undefined && x.reply === undefined) { x.copy = str(was.reply); x.what = 'summary'; } }
  // The copy that is given as it stands is not in the list above: the text itself.
  return [...by].map(([drawn, x]): CopyApart => {
    const its = pairs.find(({ h }) => answerOf(h) === drawn), reply = x.reply ?? drawn, copy = x.copy ?? drawn;
    const at = x.at ?? pairs.flatMap(({ h }) => repliesIn(h)).find((r) => r.text === drawn)?.id;
    return { at: str(at ?? (x.what === 'summary' ? 'description' : OPENER)), copy: x.what ?? (its ? 'answer' : 'first_post'), kind: kindOf(copy, reply), copy_length: copy.length, reply_length: reply.length, drawn: drawn.length, places: x.places };
  });
}
