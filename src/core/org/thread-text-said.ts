/**
 * Step `old_texts`: a first post or an answer that no message says gets its own, because every message of the
 * node is one stored message with its own id and status. Both were stored as words alone before replies were kept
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
 * Nor is one whose card the next ordinary write would change otherwise than without it (thread-step-check.ts). Pure.
 */
import { answerMark } from './answer-mark.js';
import { withAskKept } from './thread-ask-said.js';
import { isOpenerCopy } from './thread-message-fields.js';
import { hisWordsSaid } from './thread-summary-said.js';
import { isRaw, movedAs, repliesIn, storedReplies, withHeads, type Raw } from './thread-one-shape.js';
import type { ReadBy } from './thread-one-shape-once.js';
import { answerReply, FIRST_ROUND, isPointerThread, isTold, oldAnswerSays, openerReply, requestKey, requestOn, type RequestFields, type RequestThread } from './thread-requests.js';
import { Edit } from './thread-requests-edit.js';
import { withNumbers, type NumberMarks } from './thread-requests-write.js';
import { fewerWithAsk, opened, outlastsNextWrite, seenAlike, sees } from './thread-step-check.js';
import { says, standsIn } from './thread-text-stands.js';
import { unrecordedOf, type Unrecorded } from './thread-unrecorded.js';
import { exchangesOf, hisOpener } from './thread-view.js';
import { newReplyId } from './thread-reply-id.js';
import type { OrgThread } from './threads-model.js';

/** `opener`, his message's id, or `summary` for his own words on the card: where the text stands. */
export interface TextPut { reply: string; under: string; unread: boolean; open: boolean; characters: number; /** Counted unread this many times before, once for each message of his it stood under. */ was: number; /** Read with no mark of his own on it: by what came after it (`rule`), by a newer message that took its place (`newer`), or drawn with no status and counted nowhere, under a press of his (`no_status`). `his`: words of his own, stored as his. */ by?: 'rule' | 'newer' | 'no_status' | 'his' }
/**
 * `question_waits`: his question there reads as waiting. `no_number`: his message has none yet, and with one he would
 * see something else. `next_write`: with it filed, the next ordinary write of the node would open the card or change what he sees (thread-step-check.ts). `no_request`: words under a press of his whose Request is not on this thread. `letter`: under his answer to a letter.
 * `decision`: his own words on a card that waits for a decision, which are that decision's (the step `asks_filed` leaves it too).
 */
export interface TextLeft { under: string; why: 'question_waits' | 'would_change_more' | 'next_write' | 'no_number' | 'no_request' | 'letter' | 'decision'; length: number }
export interface TextsSaid { made: Raw; put: TextPut[]; left: TextLeft[]; /** Its messages that had no number have theirs. */ numbered?: true; /** They have none still: with them he would see something else. */ unnumbered?: true; /** With them, the decision only its card showed got its message: how long it is, and thread-ask-said.ts `fewer`. */ asked?: { characters: number; fewer: 0 | 1 } }

/** A text no message says; `silent`: the page draws it with no status, so nothing asks him to read it. */
type Text = Unrecorded & { silent?: true };
type Slot = Parameters<typeof answerReply>[0];
type His = OrgThread['messages'][number] & RequestFields & { answer?: Slot };
/** The answer kept on his message, as an older version stored it. */
const slotOf = (m: His | undefined): Slot | undefined => m?.answer;
const OPENER = 'opener', SUMMARY = 'summary', NONE: ReadonlySet<string> = new Set();
const closedByHim = (t: OrgThread): boolean => t.closed?.by === 'human';

/**
 * The stored threads of node `node` whose messages have no number yet, each as the node's next write would store it (thread-requests-write.ts
 * withNumbers): with their numbers, and the texts that stood under them, and a decision only the card showed, as messages; and the marks they leave. Until then such a text can be
 * filed nowhere, and its Request says no status of its own. `leave`: threads left as they are.
 */
export function numbersOf(all: ReadonlyArray<{ kept: Raw; t: OrgThread }>, node: string, marks: NumberMarks, now: number, leave: (id: string) => boolean): { made: Map<Raw, Raw>; marks: NumberMarks } {
  const { threads: given, marks: next } = withNumbers(all.map((x) => x.t), { node, marks, leave });
  // The decision only the card shows is filed by the same write, once its Request has a number (thread-ask-said.ts).
  const threads = given.map((t, i) => (t === all[i]!.t ? t : withAskKept(t, all[i]!.t, now)));
  const as = (kept: Raw, was: Raw, is: Raw): Raw => {
    const heads = new Map<unknown, Raw>();
    withHeads(is, (h) => { heads.set(h.id ?? null, h); return h; });
    return withHeads(movedAs(kept, was, is), (h) => {
      const put = repliesIn(h).length ? [] : repliesIn(heads.get(h.id ?? null) ?? {});
      return put.length ? { ...h, replies: put.map((r) => (isOpenerCopy(r) ? r : { ...r, id: newReplyId(`${String(kept.id)}|${String(h.id)}|${String(r.at)}`) })) } : h;
    });
  };
  return { marks: next, made: new Map(all.flatMap(({ kept, t }, i) => (threads[i] === t ? [] : [[kept, as(kept, t as unknown as Raw, threads[i] as unknown as Raw)] as const]))) };
}
/** Whether a message of the stored thread, or the thread, has no number yet. */
export const lacksNumbers = (kept: Raw): boolean => kept.tno === undefined || (isRaw(kept.opener) && kept.opener.req === undefined) || (Array.isArray(kept.messages) ? kept.messages : []).some((m: unknown) => isRaw(m) && m.req === undefined && m.reactsTo === undefined);

/**
 * The texts of the node that no message says (nodesTexts), then the words of the card that are the user's own and in no message of his
 * (thread-summary-said.ts hisWordsSaid; `under` says `summary`). `numbered`: as there.
 */
export function textsSaid(kept: Raw, read: ReadBy, now: number, numbered?: Raw): TextsSaid {
  const out = nodesTexts(kept, read, now, numbered), his = hisWordsSaid(out.made, read, now);
  return {
    ...out, ...(numbered && !out.numbered ? { unnumbered: true as const } : {}), made: his.made,
    put: his.put ? [...out.put, { reply: his.put.reply, under: SUMMARY, unread: false, open: his.put.open, characters: his.put.characters, was: 0, by: 'his' }] : out.put,
    left: his.left ? [...out.left, { under: SUMMARY, why: his.left === 'no_message' ? 'no_number' : his.left, length: his.length! }] : out.left,
  };
}

/** `numbered`: the thread with its missing numbers (numbersOf), when it has any. Both are stored, or neither: a number alone could have the next write file a text otherwise. */
function nodesTexts(kept: Raw, read: ReadBy, now: number, numbered?: Raw): TextsSaid {
  const t = read(kept), out: TextsSaid = { made: kept, put: [], left: [] };
  if (!t || isPointerThread(t)) return out;
  if (numbered) {
    const its = nodesTexts(numbered, read, now), { put, asked } = withNumber(kept, numbered, t), was = sees(kept, read, now), is = sees(numbered, read, now);
    const fewer = asked ? fewerWithAsk(was, is, asked.id) : seenAlike(was, is) ? 0 as const : null;
    if (fewer !== null && outlastsNextWrite(t, read(its.made)!, now)) return { ...its, put: [...put, ...its.put], numbered: true, ...(asked ? { asked: { characters: asked.characters, fewer } } : {}) };
  }
  // What only his own close of the card read is unread again when that close is undone (thread-ack-undo.ts), as every message it read is.
  const shut = closedByHim(t) ? new Set(unrecordedOf(read(opened(kept)) as unknown as RequestThread).filter((u) => !u.read).map((u) => u.under)) : NONE;
  const leave = (gs: readonly Text[][], why: TextLeft['why']): void => { out.left.push(...gs.flat().map((u) => ({ under: u.under, why, length: u.text.length }))); };
  // One text at one time is one message.
  const groups = new Map<string, Text[]>();
  for (const u of bare(kept, t)) { const key = `${u.at} ${u.text}`; groups.set(key, [...(groups.get(key) ?? []), u]); }
  const waits = new Set(groups.size ? sees(kept, read, now).waits : []), sure: Text[][] = [];
  for (const g of groups.values()) {
    if (g.some((u) => waits.has(u.under))) leave([g], 'question_waits');
    else sure.push(g);
  }
  /** Files `gs` when nothing he sees changes with it, now or at the next write; else why not. */
  const files = (gs: readonly Text[][]): TextLeft['why'] | null => {
    let made = out.made;
    const put = gs.flatMap((g): TextPut[] => {
      const to = place(made, read(made)!, g, shut);
      if (!to) return [];
      made = to.made;
      return [{ reply: to.ref, under: g.at(-1)!.under, unread: !g[0]!.read, open: !t.closed, characters: to.characters, was: g.filter((u) => !u.read).length, ...(g.every((u) => u.silent) ? { by: 'no_status' as const } : g[0]!.newer ? { by: 'newer' as const } : g[0]!.read && !g.some((u) => markedRead(t, u)) ? { by: 'rule' as const } : {}) }];
    });
    if (put.length < gs.length || !unmoved(out.made, made, read, now, gs)) return 'would_change_more';
    if (!outlastsNextWrite(read(out.made)!, read(made)!, now)) return 'next_write';
    out.made = made; out.put.push(...put);
    return null;
  };
  // Together first: of two that say the same at two times, one filed alone would speak for the other. Then each by itself, till none is left that can be.
  let todo = sure;
  while (todo.length && files(todo)) {
    const left = todo.flatMap((g) => { const why = files([g]); return why ? [{ g, why }] : []; });
    if (left.length === todo.length) { for (const { g, why } of left) leave([g], why); break; }
    todo = left.map((x) => x.g);
  }
  // One that another's message says now is not without one.
  const is = out.put.length ? read(out.made)! : t, still = out.left.length ? new Set(bare(out.made, is).map((u) => u.under)) : NONE;
  out.left = [...out.left.filter((x) => still.has(x.under)), ...outside(out.made, is)];
  return out;
}

/** The texts of `t` that got their message with the number of what they stand under, and the decision that got one. */
function withNumber(kept: Raw, numbered: Raw, t: OrgThread): { put: TextPut[]; asked?: { id: string; characters: number } } {
  let asked: { id: string; characters: number } | undefined;
  const had = new Set<unknown>();
  withHeads(kept, (h) => { if (repliesIn(h).length) had.add(h.id ?? null); return h; });
  const its = new Map(unrecordedOf(t as unknown as RequestThread).map((u) => [u.under, u])), out: TextPut[] = [];
  withHeads(numbered, (h) => {
    const under = h === numbered.opener ? OPENER : String(h.id), u = its.get(under);
    if (!had.has(h.id ?? null)) for (const r of repliesIn(h)) if (r.kind === 'ask' && r.from === 'ask') asked = { id: String(r.id), characters: String(r.text).length + String(r.ask ?? '').length }; else out.push({
      reply: String(r.id ?? h.id ?? OPENER), under, unread: !r.acted, open: !t.closed, characters: String(r.text).length, was: r.acted ? 0 : 1, ...(r.acted && u && !markedRead(t, u) ? { by: 'rule' as const } : {}),
    });
    return h;
  });
  return { put: out, ...(asked ? { asked } : {}) };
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
    // The first post's copy is the post: its id, and no number of its own.
    ...said, name: `${round}${head.next()}`, ...(!post ? { id: newReplyId(`${t.id}|${under}|${at}`) } : first?.id ? { id: first.id } : {}), ...(n === undefined ? {} : { n }),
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

/** What he sees of `made` is what he sees of `kept`, and only the texts of `gs` have a message now. */
function unmoved(kept: Raw, made: Raw, read: ReadBy, now: number, gs: ReadonlyArray<readonly Text[]>): boolean {
  const mine = new Set(gs.flat().map((u) => u.under)), bareOf = (x: Raw): Set<string> => new Set(unrecordedOf(read(x) as unknown as RequestThread).map((u) => u.under)), were = bareOf(kept), are = bareOf(made);
  // One text under two messages of his was counted for each. A summary he has not read that says it again is not read by it (`summary_reply` first).
  const twice = gs.reduce((n, g) => n + Math.max(0, g.filter((u) => !u.read).length - 1), 0);
  return seenAlike(sees(kept, read, now), sees(made, read, now), twice) && [...were].every((u) => are.has(u) !== mine.has(u));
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
