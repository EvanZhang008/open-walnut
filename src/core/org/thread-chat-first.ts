/**
 * His chat message is chat until a line of the node's takes it (once the experiment threads_chat_first,
 * everyone's since 2026-12-19; 2026-12-16, a lead counted 6 placement asks for 7 of his messages). Filing
 * still opens a provisional thread for it (thread-one-matter.ts forNowMark, `chatOnly` beside `forNow`),
 * so it has its id, its number and its place in Pending triage while its turn runs. The node is asked
 * nothing about it (thread-capture.ts hint, thread-rules.ts AGENT_OPENS_TAG_RULE), no Stop check holds
 * the turn for it and no judge reads it. At the turn end that read it
 * (thread-for-now.ts settleForNow hands each such thread here), by the turn's lines alone
 * (placeTurn, below):
 *  - a line names it: opened, its marks go and it is a card;
 *  - a line's continues names it by its number, or the turn's lines write one thread: it joins that one, as the node's merge line would
 *    (threads-store.ts mergeThread) in the turn's reply: that reply answered them, so the card keeps
 *    the state the node's line gave it, and the reminder tells the node where they went; a join the
 *    store refuses leaves it chat, as below (Walnut never makes a card of his chat by itself);
 *    His words join BEFORE the turn's lines are written where that write is no decision (joinBeforeLines),
 *    so the answer is filed under the message it answers (2026-12-23, production: the line was written 41 ms
 *    before his question joined, the answer went under his older question and his own read WIP);
 *  - else it is chat: the thread is removed (his words stay in the chat and, for Main and a lead too,
 *    in the unanswered-message record: sessions/user-asks.ts; the benchmark counts them by id and time,
 *    thread-chat-kept.ts). A thread that gained anything since
 *    (his Follow up, the node's line or summary, another thread joined or hung under it) only loses its marks.
 * The session's next message says once where this end put his messages (chatLeftLine). A message the
 * turn never read, and every message of an end with no reply words (cut off, failed, settled only),
 * keeps its mark for the next end that has them. A thread with no message of the session's (filed
 * with no session id) is never joined: the first end with words after it leaves it chat.
 * Any other write that changes a chat-only thread (the
 * node's thread_update, a line, a merge into it...) takes its mark off in the store's one write path
 * (thread-chat-only-write.ts), so it is a card from then on.
 * Only a thread with the `chatOnly` mark is ever removed, and only here
 * (tests/core/org/thread-followup-joins-doors-guard.test.ts). Never throws.
 */
import { log } from '../../logging/index.js';
import type { CardRead, CardTag } from '../../lib/card-tag.js';
import { onlyTells, turnReplyTexts } from '../../lib/card-turn.js';
import { closesNow } from './reply-card-decision.js';
import { threadIdNow, type OrgThread, type ThreadMessage, type ThreadsFile } from './threads-model.js';
import { opensForNews } from './thread-closed-by.js';
import { waitsOnHisDecisionFor } from './thread-one-matter.js';
import { cutEnd } from '../text-cut.js';
import type { ForNowTurn } from './thread-for-now.js';
import type { ReplyTurn } from './thread-mark-types.js';
import { cardSays } from './thread-said.js';

/** Where a turn end puts one chat-only thread of his. */
export type TurnPlace = { how: 'opened' } | { how: 'join'; into: string } | { how: 'chat' };

/** The thread a line writes: the one it merges into, else its own. */
const writtenBy = (c: Pick<CardTag, 'thread' | 'merge'>): string => c.merge ?? c.thread;
/** A line that names `id` in any form: its own line, a merge into it, a sub-card under it. */
const namesIt = (c: Pick<CardTag, 'thread' | 'merge' | 'under' | 'named'>, id: string): boolean => c.thread === id || c.named === id || c.merge === id || c.under === id;
/** A line whose `continues` says which of his messages it is for. */
const namesHis = (c: Pick<CardTag, 'continues' | 'byId' | 'also'>): boolean => [c, ...(c.also ?? [])].some((x) => !!x.continues?.length || !!x.byId?.continues?.length);
/** A line whose `continues` names one of his messages in `p`, by its number on this node or its id: its answer is for that message. Pure. */
export const namesHisLine = (c: Pick<CardTag, 'continues' | 'byId' | 'also'>, p: Pick<OrgThread, 'messages'> | undefined): boolean =>
  !!p && [c, ...(c.also ?? [])].some((x) => p.messages.some((m) => (m.req !== undefined && !m.reqNode && !!x.continues?.includes(m.req)) || !!x.byId?.continues?.includes(m.id)));
/** His chat-only threads of session `sid`, which a turn end of its places. Pure. */
export const chatOnlyOf = (threads: readonly OrgThread[], sid: string): OrgThread[] =>
  threads.filter((t) => t.forNow && t.chatOnly && !t.closed && !t.mergedInto && !t.movedTo && t.messages.some((m) => m.sid === sid));
/**
 * A line for `into` asks him or closes it, so his words (`p`) join only after it is written (joinBeforeLines): unanswered there, they
 * would have the store refuse it. Beside a decision, words of a line of their own that are for `p` answer it first, so it joins
 * first: by its number, whatever the decision names, or by none where the decision names another (2026-12-28: such an answer stood under his older question). Pure.
 */
export function joinsAfter(lines: readonly CardTag[], into: string, p: Pick<OrgThread, 'messages'> | undefined): boolean {
  const its = lines.filter((c) => writtenBy(c) === into), asks = its.filter((c) => c.state === 'needs');
  if (its.some(closesNow)) return true;
  if (!asks.length) return false;
  const others = asks.every((c) => namesHis(c) && !namesHisLine(c, p));
  return !its.some((c) => c.state !== 'needs' && !onlyTells(c) && !!c.part?.trim() && (namesHisLine(c, p) || (others && !namesHis(c))));
}
/** A thread his chat-only messages (`from`) may join: open here; one that waits on his decision too, as they end none by joining (thread-one-matter.ts waitsOnHisDecisionFor). The one rule placeTurn and the join's own check read. Pure but for the switches. */
const joinable = (t: OrgThread | undefined, from: Pick<OrgThread, 'messages'> | undefined): t is OrgThread => !!t && !!from && !t.closed && !t.mergedInto && !t.movedTo && !waitsOnHisDecisionFor(t, from);

/**
 * The turn's lines as the placement reads them (`reads`, each message's, oldest first), named as the
 * threads are now (threadIdNow). Unlike the lines a write reads (reply-card-decision.ts cardsNowRead),
 * a merge the store already made in this turn stays: its two ends are one thread now, and it writes
 * that thread as a line of its own would (a merge line is the form the rule teaches). Pure.
 */
export function placementLines(file: Pick<ThreadsFile, 'threads'>, reads: readonly Pick<CardRead, 'cards'>[]): CardTag[] {
  return reads.flatMap((r) => r.cards).filter((c) => !!c.thread).map((c) => {
    const thread = threadIdNow(file, c.thread);
    const merge = c.merge ? threadIdNow(file, c.merge) : undefined;
    const named = thread !== c.thread ? { named: c.thread } : {};
    if (merge && merge === thread) { const { merge: _m, ...rest } = c; return { ...rest, thread, ...named }; }
    return { ...c, thread, ...(merge ? { merge } : {}), ...named };
  });
}

/** The line whose card what he wrote goes on, of the turn's; none: it is not known (placeTurn 3). */
function lastFor(lines: readonly CardTag[]): CardTag | undefined {
  const older = (c: CardTag): boolean => [c, ...(c.also ?? [])].every((x) => x.viaRequest), plain = new Set(lines.filter((c) => !older(c)).map(writtenBy));
  // A line that opens a Request is for what he wrote now.
  const opens = lines.filter((c) => c.request === 'new').at(-1), back = lines.filter((c) => older(c) && !plain.has(writtenBy(c)));
  if (opens) return opens;
  const worded = new Set(lines.filter((c) => plain.has(writtenBy(c)) && [c, ...(c.also ?? [])].some((x) => x.part?.trim() && !namesHis(x))).map(writtenBy));
  if (back.length) return worded.size ? undefined : back.at(-1);
  // Words on one card tell which: a line with none, as progress elsewhere, is not for it.
  return worded.size > 1 ? undefined : lines.filter((c) => !worded.size || worded.has(writtenBy(c))).at(-1);
}

/**
 * Part 2 (design 2.3): where the turn end puts each chat-only thread `marked` of this turn, by the
 * turn's lines (`lines`, as placementLines reads them).
 *  1. A line names it in any form: the node's word already, `opened` (its marks go, it is a card).
 *  2. Else a line's continues names it: it `join`s that line's thread, however many the lines write (2026-12-28: a reply on two
 *     threads left his question on neither, and its answer went under his older one). Named by two lines, the first whose thread can take it has it.
 *  3. Else the thread of the turn's last line, where that can take it (open here, and not waiting on a decision his words could
 *     answer): what he wrote in the turn goes where the turn wrote, also when its lines name other messages of his (where each line
 *     names the message before, quick questions would else each stand one answer early, and the last one would be chat).
 *     A merge line writes its target; a thread merged away by a line writes none. With words on two cards, or a card written only
 *     for an older message (request="#57") and words on another, nothing tells which are for it, so it is chat; a line that opens a
 *     Request (request="new") is for it.
 *  4. Else (no line, or the last one's thread cannot, as another task's card): `chat`. An earlier line's thread is not taken for it:
 *     that line's words would stand as the answer to a question they are not about.
 * No clock and no reading of his words: the node's lines, and through joinable one order alone (whether
 * a decision was asked after his words, thread-one-matter.ts waitsOnHisDecisionFor). Pure but for the switches.
 */
export function placeTurn(threads: readonly OrgThread[], lines: readonly CardTag[], marked: readonly Pick<OrgThread, 'id'>[]): Map<string, TurnPlace> {
  const byId = new Map(threads.map((t) => [t.id, t] as const));
  const away = new Set(lines.filter((c) => c.merge && c.merge !== c.thread).map((c) => c.thread));
  const out = new Map<string, TurnPlace>(), last = lastFor(lines.filter((c) => !away.has(writtenBy(c))));
  for (const p of marked) {
    const his = byId.get(p.id), can = (c: CardTag): boolean => !away.has(writtenBy(c)) && joinable(byId.get(writtenBy(c)), his);
    // Named by a line whose card cannot take it yet (closed, until this turn's words open it), it waits for that card.
    const named = lines.filter((c) => namesHisLine(c, his)), by = named.length ? named.find(can) : last && can(last) ? last : undefined, into = by && writtenBy(by);
    if (lines.some((c) => namesIt(c, p.id))) out.set(p.id, { how: 'opened' });
    else if (into) out.set(p.id, { how: 'join', into });
    else out.set(p.id, { how: 'chat' });
  }
  return out;
}

/**
 * `file` as it reads once the turn's lines (`reads`) are written: each chat-only message of his on the thread it joins, before them or, beside a decision, after it.
 * For the reader that gives each line's words to one of his questions (turn-words.ts byRequest), which runs before the joins: with
 * neither on the card yet, a number named nothing there, and the answers to two of his chat questions were one reply under one of
 * them (2026-12-28). Nothing is written. Pure but for placeTurn's switches.
 */
export function withChatPlaced(file: ThreadsFile, sid: string, reads: readonly Pick<CardRead, 'cards'>[], turn?: Pick<ReplyTurn, 'read'>): ThreadsFile {
  const marked = chatOnlyOf(file.threads, sid).filter((t) => !turn?.read || t.messages.some((m) => turn.read!.includes(m.id)));
  if (!marked.length) return file;
  // A closed card a line may open takes them when it does (card-opened-for-line.ts), so it is read as open.
  const lines = placementLines(file, reads), places = placeTurn(file.threads.map((t) => (opensForNews(t) ? { ...t, closed: undefined } : t)), lines, marked);
  const on = (id: string): ThreadMessage[] => marked.flatMap((t) => { const p = places.get(t.id); return p?.how === 'join' && p.into === id ? t.messages : []; });
  return { ...file, threads: file.threads.map((t) => { const more = on(t.id); return more.length ? { ...t, messages: [...t.messages, ...more].sort((a, b) => a.at.localeCompare(b.at)) } : t; }) };
}

/** The most messages the reminder names in each of its parts, and the characters of each it quotes. */
export const CHAT_LEFT_MAX = 4;
export const CHAT_LEFT_WORDS = 40;

/** A message of his as the reminder names it. */
export type Said = { req?: number; text: string; id?: string; /** A line of the turn named it, so the agent chose its place. */ named?: true; /** The Request it is in now. */ request?: { no?: number; title: string } };

/** At most CHAT_LEFT_MAX of `msgs`, by number and their first words, and how many more. */
export function saidOf(msgs: readonly Said[], max = CHAT_LEFT_MAX): string {
  const said = msgs.slice(0, max).map((m) => {
    // A line to the session, never a card's words: cut at a code-point boundary, not by the store's cut (thread-answer-max.ts clipTo).
    const flat = m.text.replace(/\s+/g, ' ').trim();
    const words = flat.length <= CHAT_LEFT_WORDS ? flat : `${flat.slice(0, cutEnd(flat, CHAT_LEFT_WORDS - 1))}…`;
    return `${m.req !== undefined ? `#${m.req} ` : ''}${JSON.stringify(words)}${m.request ? ` in Request ${m.request.no === undefined ? '' : `#${m.request.no} `}${JSON.stringify(m.request.title)}` : ''}`;
  });
  return `${said.join('; ')}${msgs.length > max ? ` and ${msgs.length - max} more` : ''}`;
}

/**
 * The reminder a turn end rides on the session's next message, once (design 2.5): which of his
 * messages it put on a thread no line of theirs named (`put`, by thread), and which it left on no
 * thread (`left`), by number and words, with the one door to track one later. Walnut opens nothing.
 * `several`: the turn held more than one message of his, so one no line named may be another matter than the card it
 * went on (2026-12-30: two matters in one turn, both filed on the one card it wrote): the calls that put it right are said.
 * '' for none. Pure.
 */
export function chatLeftLine(left: readonly Said[], put: ReadonlyMap<string, readonly Said[]> = new Map(), several = false): string {
  const parts = [...put].filter(([, msgs]) => msgs.length).map(([id, msgs]) => `Put on ${id}: ${saidOf(msgs)}.${several ? putRight(id, msgs.find((m) => !m.named)) : ''}`);
  if (left.length) parts.push(`On no thread, kept as chat: ${saidOf(left)}. To track one: thread_file with his words.`);
  return parts.length ? `- ${parts.join(' ')}` : '';
}

/** The calls that move a message Walnut placed on card `on` by itself: to a Request of its own there, or to another card. '' for none such. Pure. */
function putRight(on: string, m: Said | undefined): string {
  if (!m?.id) return '';
  const own = JSON.stringify({ id: on, request: { title: '...', messages: [m.req === undefined ? m.id : `#${m.req}`] } });
  return ` No line of yours named it. Another matter: thread_update ${own}, or on another card: thread_split ${JSON.stringify({ id: on, message: m.id, merge_into: 'th-...' })}.`;
}

/** `put` with the Request each message is in now, once the turn's lines are written, and whether the turn held more than one message of his. */
async function placedNow(input: ForNowTurn, put: ReadonlyMap<string, readonly Said[]>, left = 0): Promise<{ put: Map<string, Said[]>; several: boolean }> {
  const [store, { requestsOn }] = await Promise.all([import('./threads-store.js'), import('./request-place.js')]);
  const { threads } = await store.readThreads(input.taskId), { after, upTo, sid } = input.turn;
  const now = new Map([...put].map(([id, msgs]) => {
    const t = threads.find((x) => x.id === id), all = t ? requestsOn(t) : [];
    return [id, msgs.map((m) => { const r = m.id ? all.find((x) => x.ids.includes(m.id!)) : undefined; return r ? { ...m, request: { ...(r.no === undefined ? {} : { no: r.no }), title: r.title ?? t!.title } } : m; })] as const;
  }));
  const mine = new Set([...put.values()].flat().map((m) => m.id));
  if (after) for (const t of threads) for (const m of t.messages) if (m.sid === sid && m.at > after && m.at <= upTo) mine.add(m.id);
  return { put: now, several: mine.size + left > 1 };
}

/** What this end put on threads before its lines were written, said again with the Request each message is in since (the settle had nothing more to tell). Never throws. */
export async function tellPlaced(input: ForNowTurn): Promise<void> {
  if (!input.put?.size) return;
  try {
    const { put, several } = await placedNow(input, input.put);
    (await import('../sessions/status-riding.js')).rideLine(input.sessionId, chatLeftKey(input.sessionId, input.turn.upTo), chatLeftLine([], put, several));
  } catch (err) {
    log.task.warn('one matter: where his words went was not told', { taskId: input.taskId, error: err instanceof Error ? err.message : String(err) });
  }
}

/** A thread still as a turn end may remove it: chat only, open, his chat messages alone (`ids`, as read), nothing of the node's on it, nothing joined or hung under it. Pure. */
export function stillChat(threads: readonly OrgThread[], t: OrgThread, ids: readonly string[]): boolean {
  if (!t.forNow || !t.chatOnly || t.closed || t.mergedInto || t.movedTo || t.apart || t.branchOf) return false;
  if (t.messages.length !== ids.length || t.messages.some((m, i) => m.id !== ids[i] || m.via !== 'chat')) return false;
  // The chat reply stored on his message (thread-answers.ts) is the chat's own: it stays in the chat, so it keeps nothing here.
  if (t.replyAt || cardSays(t) || t.lineReplyAt || t.opener) return false;
  return !threads.some((x) => x.mergedInto?.id === t.id || x.branchOf?.id === t.id);
}

/** His messages of `t` the reminder names: their number (#n) and words. Pure. */
const saidIn = (t: OrgThread, lines: readonly CardTag[] = []): Said[] =>
  t.messages.map((m: ThreadMessage) => ({ ...(m.req !== undefined && !m.reqNode ? { req: m.req } : {}), text: m.text, id: m.id, ...(lines.some((c) => namesHisLine(c, t)) ? { named: true as const } : {}) }));

/** The riding key of one turn end's reminder: one per end, so it rides once. */
export const chatLeftKey = (sid: string, upTo: string): string => `chat-left:${sid}:${upTo}`;

/** The end had reply words: only such an end places or removes (a cut-off, failed or settled-only end, or one with none, keeps the marks for the next). */
const hadWords = (input: ForNowTurn): boolean => input.judge && turnReplyTexts(input).some((t) => !!t?.trim());

/**
 * The joins of this end that come first: each chat-only thread of his this turn read whose words the turn's
 * lines (`reads`, the Stop check's held lines the oldest) put on one thread joins it now, by the same rules and the
 * same write as at the settle (placeTurn, joinTurn), so the lines written next find his message there. A line that
 * asks him (state needs) or closes the thread on his words is written first: his words, on the thread before the ask,
 * would read as written since it last asked, and the store would refuse it. The caller asks again once those stand
 * (`decided`), before the words above them are filed. `opens`: the closed cards those lines open
 * (card-opened-for-line.ts), each opened here only as his words join it. What joins is kept on `input.put`, for the settle's
 * reminder, which rides from here on. Answers whether any did. Never throws.
 */
export async function joinBeforeLines(input: ForNowTurn, stored: readonly OrgThread[], reads: readonly Pick<CardRead, 'cards'>[], decided = false, opens?: ReadonlySet<string>): Promise<boolean> {
  try {
    const threads = opens?.size ? stored.map((t) => (opens.has(t.id) ? { ...t, closed: undefined } : t)) : stored;
    const marked = chatOnlyOf(threads, input.turn.sid);
    if (!marked.length || !hadWords(input)) return false;
    const { otherTurns, unreadByTurn } = await import('./thread-for-now.js');
    const lines = placementLines({ threads: [...threads] }, reads);
    const places = placeTurn(threads, lines, marked);
    const put = (input.put ??= new Map<string, Said[]>());
    let any = false;
    for (const t of marked) {
      const place = places.get(t.id);
      if (place?.how !== 'join' || unreadByTurn(t, input.turn) || otherTurns(t, input.turn) || (!decided && joinsAfter(lines, place.into, t))) continue;
      if (!(await joinTurn(input, t, place.into, !decided, !!opens?.has(place.into)))) continue;
      any = true;
      put.set(place.into, [...(put.get(place.into) ?? []), ...saidIn(t, lines)]);
      log.task.info('one matter: placed', { taskId: input.taskId, provisional: t.id, stopRan: input.stopRan, chatFirst: true, by: 'session', how: 'turn', first: true, kept: place.into });
    }
    // Told now; the settle says it again under the same key when it has more to tell.
    if (any) (await import('../sessions/status-riding.js')).rideLine(input.sessionId, chatLeftKey(input.sessionId, input.turn.upTo), chatLeftLine([], put));
    return any;
  } catch (err) {
    log.task.warn('one matter: his words were not joined before the turn\'s lines', { taskId: input.taskId, error: err instanceof Error ? err.message : String(err) });
    return false;
  }
}

/**
 * Settle the chat-only threads `marked` this end hands over (thread-for-now.ts settleForNow), by the
 * turn's lines (`reads`, read through placementLines), over `threads` as read. `clear`: the marks of
 * these ids go (thread-for-now.ts writeMarks). Never throws.
 */
export async function settleChatFirst(input: ForNowTurn, threads: readonly OrgThread[], reads: readonly Pick<CardRead, 'cards'>[], marked: readonly OrgThread[], clear: (ids: string[]) => Promise<unknown>): Promise<void> {
  try {
    const row = (provisional: string, more: Record<string, unknown>) => log.task.info('one matter: placed', { taskId: input.taskId, provisional, stopRan: input.stopRan, chatFirst: true, ...more });
    // Cut off, failed, settled only, or no words: nothing was said of his messages yet; the next end with words places them.
    if (!hadWords(input)) { for (const t of marked) row(t.id, { by: 'none', how: 'next_end', kept: t.id }); return; }
    const { leftBehind, otherTurns, ownRead, unreadByTurn } = await import('./thread-for-now.js');
    const places = placeTurn(threads, placementLines({ threads: [...threads] }, reads), marked);
    const lines = placementLines({ threads: [...threads] }, reads);
    const opened: string[] = [];
    const chat: OrgThread[] = [];
    const put = new Map<string, Said[]>(input.put ?? []);
    for (const t of marked) {
      const place = places.get(t.id) ?? { how: 'chat' as const };
      if (place.how === 'opened') { opened.push(t.id); row(t.id, { by: 'session', how: 'opened', kept: t.id }); }
      // No message of this session's (another session's, or filed with no session id by an older release or
      // another door): this end never read them, so it neither joins nor removes them, and its reminder never
      // names them. They keep their mark for the session that got them (review 2026-12-20: any session's end
      // removed them, and told a session that never had them; before 2026-12-19 Walnut made a card of them).
      else if (!t.messages.some((m) => m.sid === input.turn.sid)) row(t.id, { by: 'none', how: t.messages.some((m) => m.sid) ? 'other_session' : 'no_session', kept: t.id });
      // Not read by this end, which is behind a newer one: here only because no end is left to place it (outrunSettles).
      else if (input.outrun && !ownRead(t, input.turn)) chat.push(t);
      // Still queued, or filed after the end, whenever its mark was set: the turn that reads it places it.
      else if (unreadByTurn(t, input.turn)) row(t.id, { by: 'none', how: 'unread', kept: t.id });
      // Another turn read it: that turn's end, heard late, places it by its own lines (turn-read-his.ts), never this one's.
      else if (otherTurns(t, input.turn)) { if (leftBehind(t, input)) chat.push(t); else row(t.id, { by: 'none', how: 'other_turn', kept: t.id }); }
      else if (place.how === 'join') {
        if (await joinTurn(input, t, place.into)) {
          row(t.id, { by: 'session', how: 'turn', kept: place.into });
          put.set(place.into, [...(put.get(place.into) ?? []), ...saidIn(t, lines)]);
        // The store refused it (the way rule, a decision waiting on him...): it stays chat with the reminder, never a card
        // Walnut made by itself (2026-12-19; it made one here since 2026-12-17 QA). The session opens one with thread_create.
        } else { row(t.id, { by: 'none', how: 'join_refused', kept: t.id }); chat.push(t); }
      } else chat.push(t);
    }
    if (opened.length) await clear(opened);
    const gone = chat.length ? await leaveAsChat(input, chat, row) : [];
    const said = gone.flatMap((t) => saidIn(t)), at = await placedNow(input, put, said.length);
    const line = chatLeftLine(said, at.put, at.several);
    delete input.put; // told here, with the rest
    if (!line) return;
    const { rideLine } = await import('../sessions/status-riding.js');
    rideLine(input.sessionId, chatLeftKey(input.sessionId, input.turn.upTo), line);
  } catch (err) {
    log.task.warn('one matter: chat-only threads of his were not settled', { taskId: input.taskId, error: err instanceof Error ? err.message : String(err) });
  }
}

/**
 * `t` joins `into`, the one thread the turn's lines write, as a merge line of the node's would, in
 * the turn's reply (`replyTurn`): that reply read and answered his messages, so `into` keeps the
 * state the node's line gave it (thread-question.ts mergedState; with no reply turn an answered card
 * turned working and stayed so, review 2026-12-17 N1). The reminder names them, so the node can
 * reopen one it did not finish. Checked inside the write: `t` still chat only with the messages read,
 * `into` still joinable, so the store never refuses it.
 * `lineToCome`: the turn's line for `into` is written after this join
 * (joinBeforeLines) and alone says answered (2026-12-25: his new message stood on a card
 * called answered with only "handed to another task" under it).
 * An end behind a newer one (`input.outrun`) moves no state: the newer reply says where the card stands.
 * `opens`: a line of the turn opens `into`, which is closed: opened first, as news opens it (news-opens-card.ts openedFor).
 * Answers whether it joined.
 */
async function joinTurn(input: ForNowTurn, t: OrgThread, into: string, lineToCome = false, opens = false): Promise<boolean> {
  const ids = t.messages.map((m) => m.id);
  try {
    const store = await import('./threads-store.js');
    if (opens) {
      const { openedFor } = await import('./news-opens-card.js');
      await store.writeThreadsFor(input.taskId, (cur) => ({ file: { ...cur, threads: cur.threads.map((x) => (x.id === into && opensForNews(x) ? openedFor(x, new Date().toISOString()) : x)) }, out: undefined, changed: { kind: 'updated', threadId: into } }));
    }
    await store.mergeThread(input.taskId, t.id, into, `task:${input.taskId}`, {
      replyTurn: input.turn,
      ...(lineToCome ? { lineToCome } : {}),
      ...(input.outrun ? { stateStays: true } : {}),
      // It was never a card he saw: it leaves no closed "Merged into" row behind (2026-12-17 QA: one row per follow-up in Closed).
      record: false,
      when: (cur) => {
        const p = cur.threads.find((x) => x.id === t.id);
        return !!p && !!p.chatOnly && !!p.forNow && p.messages.length === ids.length && p.messages.every((m, i) => m.id === ids[i]) && joinable(cur.threads.find((y) => y.id === into), p);
      },
    });
    return true;
  } catch (err) {
    log.task.info('one matter: a chat-only thread did not join the turn\'s thread', { taskId: input.taskId, provisional: t.id, into, error: err instanceof Error ? err.message : String(err) });
    return false;
  }
}

/** One locked write: each of `chat` still as read goes (stillChat), any other loses its marks and stays a card. Answers the threads removed. */
async function leaveAsChat(input: ForNowTurn, chat: readonly OrgThread[], row: (id: string, more: Record<string, unknown>) => void): Promise<OrgThread[]> {
  const read = new Map(chat.map((t) => [t.id, t.messages.map((m) => m.id)] as const));
  const store = await import('./threads-store.js');
  const { gone, kept } = await store.writeThreadsFor(input.taskId, (cur) => {
    const out = { gone: [] as OrgThread[], kept: [] as string[] };
    const threads = cur.threads.flatMap((t) => {
      const ids = read.get(t.id);
      if (!ids || !t.forNow || !t.chatOnly) return [t];
      if (stillChat(cur.threads, t, ids)) { out.gone.push(t); return []; }
      out.kept.push(t.id);
      const { forNow: _f, chatOnly: _c, ...rest } = t;
      return [rest as OrgThread];
    });
    const n = out.gone.length + out.kept.length;
    return { file: { ...cur, threads }, out, ...(n ? { changed: { kind: 'swept' as const } } : {}) };
  });
  for (const t of gone) row(t.id, { by: 'none', how: 'chat' });
  for (const id of kept) row(id, { by: 'none', how: 'own', kept: id });
  // No thread holds them now: the Threads benchmark still counts them, by id and time, and a card's words="..." finds when he sent them (thread-chat-kept.ts).
  if (gone.length) {
    const { chatKeyOf, noteChatKept } = await import('./thread-chat-kept.js');
    await noteChatKept(input.taskId, gone.flatMap((t) => t.messages.map((m) => ({ id: m.id, at: m.at, key: chatKeyOf(m.text), ...(m.req !== undefined && !m.reqNode ? { req: m.req } : {}), ...(m.sid ? { sid: m.sid } : {}) }))))
      .catch((err) => log.task.warn('one matter: his messages kept as chat were not kept for the benchmark', { taskId: input.taskId, error: err instanceof Error ? err.message : String(err) }));
  }
  return gone;
}
