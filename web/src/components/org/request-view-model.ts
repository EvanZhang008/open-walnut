/**
 * The new Threads screen (experiment threads_request_view; design of 2026-12-08, "the recommended
 * one"): what it draws, from the stored requests and replies (experiment threads_requests,
 * src/core/org/thread-requests.ts). Pure and browser-safe.
 *
 * - The list groups REQUESTS by their one status (requestStatus): Needs you, For your information,
 *   In progress, Done. A thread has no status of its own: it is a header over its requests of that
 *   group, saying how many of its requests stand in another group. One thread can stand in several.
 * - Under a request, each reply of the node is a card named as stored (A1, A2; B1 for the next round).
 *   Holding words ("OK, understood", kind working) make no card: the request stays In progress, its
 *   newest holding words one quiet line. An answer that replaces an earlier one (its `replaces`
 *   names it: the node corrected that answer) is the card, the one it replaces folds under its
 *   Earlier; two answers that both stand are two cards. Unread cards left for COMPACT_AFTER_MS fold
 *   into one card A(1,2,3), the originals one click away.
 * - The decision a request waits on is one card with its choices (never a second card for it).
 *
 * The page's stay (useRequestStay.ts) passes `keep`: cards he acted on in this stay stay drawn
 * (greyed) where they were, and `placed`: each request's group as drawn at his first press, so
 * nothing moves under his hand until the stay ends.
 */
import { requestKey, requestsOf, type RequestStatus, type RequestThread, type ThreadReply, type ThreadRequestView } from '../../../../src/core/org/thread-requests';
import { wordsMark, type ReadableVersion } from '../../../../src/core/org/thread-readable';
import type { OrgThread, OrgThreadMessage, OrgThreadPatch } from '@/api/org-threads';
import { ackAnswersPatch } from './thread-card-ack';
import { replyAcks } from './thread-card-actions';
import { isLocalWords } from './thread-drawn-now';
import type { CardEntry } from '../../../../src/core/org/thread-card-entries';
import { FOR_INFO_LABEL, THREAD_GROUP_LABELS } from '@open-walnut/thread-groups';
import { changedForHimAt } from '@open-walnut/thread-view';

/** Where the screen keeps its views (view-memory.ts): the thread page open, Done and Snoozed unfolded, each fold. */
export const REQUEST_VIEW_PAGE = 'threads-requests';

/** The groups, in the order the list draws them. */
export const REQUEST_GROUPS: readonly RequestStatus[] = ['needs', 'fyi', 'working', 'done'];

/** The groups' words: the thread groups' own (thread-groups.ts), so a word lives in one place; a finished request reads the finished group's Done. */
export const REQUEST_GROUP_LABEL: Record<RequestStatus, string> = {
  needs: THREAD_GROUP_LABELS.needs,
  fyi: FOR_INFO_LABEL,
  working: 'In progress',
  done: THREAD_GROUP_LABELS.finished,
};

/** Unread cards of one request left this long fold into one card A(1,2,3). */
export const COMPACT_AFTER_MS = 2 * 60 * 60_000;
/** At least this many unread cards fold. */
export const COMPACT_MIN = 2;

/** One request of one thread, with its key on the page (the thread and its number, or its place). */
export interface RequestEntry {
  t: OrgThread;
  r: ThreadRequestView;
  key: string;
  /** Its place in its thread (0-based), for a request not numbered yet. */
  i: number;
}

export interface ThreadInGroup {
  t: OrgThread;
  requests: RequestEntry[];
  /** How many of its requests stand in the other groups. */
  elsewhere: number;
  /** Snoozed, drawn only while the stay holds it in place: counted in no group. */
  snoozed?: true;
}

export type RequestGroups = Record<RequestStatus, ThreadInGroup[]>;

/** A request's key on the page: unique across the node's threads. */
export const entryKey = (t: Pick<OrgThread, 'id'>, r: Pick<ThreadRequestView, 'no' | 'node' | 'round'>, i: number): string =>
  `${t.id}|${r.no !== undefined ? requestKey(r.no, r.node) : `${r.round}@${i}`}`;

/** The thread's own number, as drawn ("T12"), or none before it is numbered. */
export const threadNo = (t: OrgThread): string | null => {
  const n = (t as OrgThread & { tno?: number }).tno;
  return Number.isSafeInteger(n) && n! >= 1 ? `T${n}` : null;
};

/** A request's number as drawn ("#57"), or none before it is numbered. */
export const requestNo = (r: Pick<ThreadRequestView, 'no'>): string | null => (r.no !== undefined ? `#${r.no}` : null);

/** A thread record the screen draws: the node's own, live (no merged or moved copy, no pointer, no task's thread popped up here). */
export function liveHere(t: OrgThread): boolean {
  if (t.owner || t.mergedInto || t.movedTo) return false;
  return !!t.messages.length || !!t.opener;
}

/** Put aside by his Snooze until a later time (the Snoozed list draws it instead). */
export const snoozedNow = (t: OrgThread, now: number): boolean => !!t.snoozed && !t.closed && Date.parse(t.snoozed.until) > now;

/** A request of thread `t` is held where it was drawn by the page's stay (`placed`, useRequestStay.ts). */
const heldHere = (t: Pick<OrgThread, 'id'>, placed?: ReadonlyMap<string, RequestStatus>): boolean => {
  if (!placed) return false;
  const head = `${t.id}|`;
  for (const k of placed.keys()) if (k.startsWith(head)) return true;
  return false;
};

/**
 * Drawn in the groups: a live thread not snoozed, or one the stay holds where it was drawn at his first
 * press (his Snooze keeps the thread in its place, greyed, till the stay ends; then it moves to Snoozed).
 */
function drawnHere(t: OrgThread, now: number, placed?: ReadonlyMap<string, RequestStatus>): boolean {
  return liveHere(t) && (!snoozedNow(t, now) || heldHere(t, placed));
}

/**
 * The threads drawn with their old card: open, not snoozed, popped up from a task below or waited on
 * by an approval; the ones waiting on him first, then the newest. `all` is the section's rows as its
 * stay draws them (useAckStay drawStays). While the stay runs (QA recheck 2026-12-10: his choice took
 * the card out of the section within half a second, to read Waiting far down the list), a card it
 * holds (`held`: greyed whole or in part by his press) stays in the section whatever the server files
 * meanwhile (an approval answered, the thread his reply made the node's turn), and the cards keep the
 * order they were drawn in (`order`: the ids as drawn before; one that comes meanwhile joins at the
 * end). Pure.
 */
export function oldCardThreads(all: readonly OrgThread[], waiting: ReadonlyMap<string, number>, now: number, held?: { has: (id: string) => boolean }, order?: readonly string[] | null): OrgThread[] {
  const list = all
    .filter((t) => !!held?.has(t.id) || (!t.closed && !t.mergedInto && !t.movedTo && !snoozedNow(t, now) && (!!t.owner || waiting.has(t.id))))
    .sort((a, b) => Number(b.state === 'needs') - Number(a.state === 'needs') || changedForHimAt(b).localeCompare(changedForHimAt(a)) || a.id.localeCompare(b.id));
  if (!order?.length) return list;
  const at = new Map(order.map((id, i) => [id, i]));
  const place = (t: OrgThread) => at.get(t.id) ?? Infinity;
  // A stable sort: the ones drawn before in their order, the new ones after them in the order above.
  return list.sort((a, b) => place(a) - place(b));
}

/**
 * The group the section of old cards is drawn right after (QA walk 2026-12-09: at 390 px the old
 * cards filled the first screen and the groups that need him came after a scroll): after Needs you
 * when one of them waits on him (a task below's question, an approval), else after For your
 * information, so the groups that need him always come first. Pure.
 */
export const oldCardsAfter = (anyNeeds: boolean): RequestStatus => (anyNeeds ? 'needs' : 'fyi');

/** His snoozed threads, the soonest back first (the Snoozed list at the bottom); one the stay still holds in its group is not here yet. Pure. */
export function snoozedThreads(threads: readonly OrgThread[], now: number, placed?: ReadonlyMap<string, RequestStatus>): OrgThread[] {
  return threads.filter((t) => liveHere(t) && snoozedNow(t, now) && !heldHere(t, placed)).sort((a, b) => a.snoozed!.until.localeCompare(b.snoozed!.until));
}

/**
 * The record the thread page draws for `id`: the live one, following a merge to the thread it went
 * into; none when it is no longer the node's own here (moved away, a task's thread), so the page
 * falls back to the list instead of drawing a copy whose keys write to a merged record. Pure.
 */
export function pageThread(threads: readonly OrgThread[], id: string): OrgThread | undefined {
  let t = threads.find((x) => x.id === id);
  for (let hops = 0; t?.mergedInto && hops < 4; hops++) { const into = t.mergedInto.id; t = threads.find((x) => x.id === into); }
  return t && liveHere(t) ? t : undefined;
}

/**
 * The thread as its requests are read: on a numbered thread, his words drawn before the server files
 * them (thread-drawn-now.ts heardOn) are left out. They carry no number yet, so the old reading would
 * make them, with his earlier words, a request of their own that leaves again when the server answers
 * (2026-12-09: his choice "180 litres" drew a request for a moment and moved what is below it); the
 * card he pressed says what he did meanwhile, and the server's answer brings the filed request.
 */
function asFiled(t: OrgThread): OrgThread {
  const r = t as unknown as RequestThread;
  const numbered = r.opener?.req !== undefined || r.messages.some((m) => m.req !== undefined);
  return numbered && t.messages.some(isLocalWords) ? { ...t, messages: t.messages.filter((m) => !isLocalWords(m)) } : t;
}

/** The requests of a thread as the screen keys them. Pure. */
export function entriesOf(t: OrgThread): RequestEntry[] {
  return requestsOf(asFiled(t) as unknown as RequestThread).map((r, i) => ({ t, r, i, key: entryKey(t, r, i) }));
}

/** The newest time anything happened on a request: its words or its newest reply. */
const lastAt = (r: ThreadRequestView): string => r.replies.reduce((m, x) => (x.at > m ? x.at : m), r.at);

/**
 * The node's requests in their groups, each group's threads newest first, each thread's requests in
 * its own order. `placed`: a request's group held by the page's stay (useRequestStay.ts). Pure.
 */
export function requestGroups(threads: readonly OrgThread[], now: number, placed?: ReadonlyMap<string, RequestStatus>, order?: ReadonlyMap<string, number>): RequestGroups {
  const out: RequestGroups = { needs: [], fyi: [], working: [], done: [] };
  const newest = new Map<ThreadInGroup, string>();
  for (const t of threads) {
    if (!drawnHere(t, now, placed)) continue;
    const entries = entriesOf(t);
    const by = new Map<RequestStatus, RequestEntry[]>();
    for (const e of entries) {
      const g = placed?.get(e.key) ?? e.r.status;
      (by.get(g) ?? by.set(g, []).get(g)!).push(e);
    }
    // While the stay holds, a row's "n more requests" counts only the requests drawn at his first press:
    // a request filed since (his own Reply's next round) never grows the header above the card he pressed.
    const counted = placed ? entries.filter((e) => placed.has(e.key)) : entries;
    // Snoozed and held in place by the stay: drawn greyed, counted nowhere (it asks nothing of him until it is back).
    const away = snoozedNow(t, now);
    for (const [g, list] of by) {
      const row: ThreadInGroup = { t, requests: list, elsewhere: counted.filter((e) => !list.includes(e)).length, ...(away ? { snoozed: true } : {}) };
      newest.set(row, list.reduce((m, e) => { const a = lastAt(e.r); return a > m ? a : m; }, ''));
      out[g].push(row);
    }
  }
  // While the page's stay holds (`order`: each row's place at his first press), the rows drawn then keep
  // their order and anything new comes after them: nothing moves under his hand.
  const at = (g: RequestStatus, row: ThreadInGroup) => order?.get(rowKey(g, row.t)) ?? Infinity;
  for (const g of REQUEST_GROUPS) out[g].sort((a, b) => (at(g, a) - at(g, b)) || newest.get(b)!.localeCompare(newest.get(a)!) || a.t.id.localeCompare(b.t.id));
  return out;
}

/** A row's key in the stay's held order: its group and its thread. */
export const rowKey = (g: RequestStatus, t: Pick<OrgThread, 'id'>): string => `${g}|${t.id}`;

/** Each row's place in its group as drawn now (what the stay holds at his first press). Pure. */
export function rowOrder(groups: RequestGroups): Map<string, number> {
  return new Map(REQUEST_GROUPS.flatMap((g) => groups[g].map((row, i) => [rowKey(g, row.t), i] as const)));
}

/**
 * How many requests each group holds, by their status as the server has it now: the ONE rule the
 * group heads, the thread page and the header count read. A request the stay keeps drawn in the group
 * it was in (greyed, his choice made) is no longer counted there, nor a thread he snoozed that it
 * holds in place; his Undo brings it back into the count. Pure.
 */
export function groupCounts(groups: RequestGroups): Record<RequestStatus, number> {
  const out = { needs: 0, fyi: 0, working: 0, done: 0 } as Record<RequestStatus, number>;
  for (const g of REQUEST_GROUPS) for (const row of groups[g]) if (!row.snoozed) for (const e of row.requests) out[e.r.status]++;
  return out;
}

/** The figures over the screen (the node's header and tab): its threads with a request for him (Needs you or For your information) and its requests that need him. Pure. */
export function requestHeadCounts(threads: readonly OrgThread[], now: number): { shown: number; needs: number } {
  let shown = 0;
  let needs = 0;
  for (const t of threads) {
    if (!drawnHere(t, now)) continue;
    const st = entriesOf(t).map((e) => e.r.status);
    if (st.some((s) => s === 'needs' || s === 'fyi')) shown++;
    needs += st.filter((s) => s === 'needs').length;
  }
  return { shown, needs };
}

/** A card under a request. */
export type ReplyCard =
  /** One reply; `earlier`: the answers this one replaced, oldest first. */
  | { kind: 'reply'; name: string; reply: ThreadReply; earlier: ThreadReply[]; unread: boolean }
  /** Unread replies folded into one: drawn with the newest's words (said to be the newest, no summary), every original one click away. */
  | { kind: 'compact'; name: string; replies: ThreadReply[]; unread: boolean }
  /** The decision the request asks him; `open`: it still waits on him. */
  | { kind: 'decision'; name: string; reply: ThreadReply; open: boolean; unread: boolean };

/**
 * A card's key on the page that survives a newer answer (A2 becomes A3 with Earlier [A2]) and the fold
 * (A1 and A2 become A(1,2)): the first reply of its chain. An open Reply field and its draft stay. Pure.
 */
export const cardKey = (c: ReplyCard): string => (c.kind === 'compact' ? c.replies[0]!.name : c.kind === 'reply' ? (c.earlier[0]?.name ?? c.name) : c.name);

export interface RequestCards {
  /** The cards drawn in sight: unread ones, and ones kept by the stay. */
  cards: ReplyCard[];
  /** The cards he has read (the thread page folds them behind one line). */
  read: ReplyCard[];
  /** The node's newest holding words with no card after them: one quiet line. */
  holding: ThreadReply | null;
}

/** The names of the replies a card stands for. */
export const namesOf = (c: ReplyCard): string[] => (c.kind === 'compact' ? c.replies.map((r) => r.name) : c.kind === 'reply' ? [c.reply.name, ...c.earlier.map((r) => r.name)] : [c.reply.name]);

/** "A(1,2,3)": the round letter and the places of the replies folded into one card. */
export function compactName(replies: readonly ThreadReply[]): string {
  const round = /^[A-Z]+/.exec(replies[0]?.name ?? '')?.[0] ?? '';
  const places = replies.map((r) => /(\d+)$/.exec(r.name)?.[1] ?? '?');
  return `${round}(${places.join(',')})`;
}

/** Where a card is drawn under its request: among its cards in sight, or in its read fold. */
export type CardPlace = 'sight' | 'read';

/**
 * The cards of one request. `keep`: names of replies he acted on in this stay (drawn where they
 * were, greyed); `now`: the time that decides a fold (the stay holds it still); `pin`: reply names
 * of a card he is busy on (an open, unsent field, a Branch out on its way; useCardPin.ts), held in
 * the place it was drawn in when he began, whatever its reads and the stay say: React would mount
 * it anew in the other list and drop his open box with it. Pure.
 */
export function requestCards(r: ThreadRequestView, now: number, keep: ReadonlySet<string> = new Set(), pin: ReadonlyMap<string, CardPlace> = new Map()): RequestCards {
  const unread = (x: ThreadReply) => !x.acted;
  const replies = r.replies;
  // The newest decision that still waits on him: only the status rule knows; a needs request has one.
  let openAsk = -1;
  if (r.status === 'needs') for (let i = replies.length - 1; i >= 0; i--) if (replies[i]!.kind === 'ask') { openAsk = i; break; }
  const all: ReplyCard[] = [];
  let pendingEarlier: ThreadReply[] = [];
  let lastCardAt = '';
  for (let i = 0; i < replies.length; i++) {
    const x = replies[i]!;
    if (x.kind === 'working') continue;
    if (x.kind === 'ask') {
      // A decision that no longer waits on him (settled by a later answer, asked again, taken back) is read: nothing on it to press.
      all.push({ kind: 'decision', name: x.name, reply: x, open: i === openAsk, unread: i === openAsk });
      lastCardAt = x.at;
      continue;
    }
    if (x.kind === 'answer') {
      // An answer that replaces an earlier one (`replaces`, set where the node corrected that answer)
      // folds it, and what it had folded, under its Earlier; a newer answer alone replaces nothing.
      const gone = x.replaces;
      const prev = gone ? all.findIndex((c) => c.kind === 'reply' && namesOf(c).includes(gone)) : -1;
      if (prev >= 0) {
        const old = all.splice(prev, 1)[0] as Extract<ReplyCard, { kind: 'reply' }>;
        pendingEarlier = [...old.earlier, old.reply];
      }
      all.push({ kind: 'reply', name: x.name, reply: x, earlier: pendingEarlier, unread: unread(x) || pendingEarlier.some(unread) });
      pendingEarlier = [];
      lastCardAt = x.at;
      continue;
    }
    all.push({ kind: 'reply', name: x.name, reply: x, earlier: [], unread: unread(x) });
    lastCardAt = x.at;
  }
  // Holding words said after every card: the one quiet line ("OK, understood" is no card).
  const last = replies[replies.length - 1];
  const holding = last && last.kind === 'working' && last.at >= lastCardAt ? last : null;
  const pinOf = (c: ReplyCard): CardPlace | undefined => { for (const n of namesOf(c)) { const p = pin.get(n); if (p) return p; } return undefined; };
  // Pinned in sight counts as kept there: a fold he is busy on stays that fold.
  const kept = (c: ReplyCard) => namesOf(c).some((n) => keep.has(n)) || pinOf(c) === 'sight';
  const inSight = all.filter((c) => pinOf(c) !== 'read' && (c.unread || kept(c)));
  const read = all.filter((c) => !inSight.includes(c));
  return { cards: foldUnread(inSight, now, kept), read, holding };
}

/**
 * Unread reply cards left COMPACT_AFTER_MS: one card A(1,2,3) in the place of the first. A decision
 * never folds. The cards he acted on in this stay fold only among themselves, by the same rule on the
 * clock the stay holds: the fold he pressed stays that fold, greyed in place (every unread plain card
 * was in it, so it is all he could press), never three cards drawn anew; a new reply is one more card
 * beside it, and a card he pressed alone stays alone.
 */
function foldUnread(cards: ReplyCard[], now: number, kept: (c: ReplyCard) => boolean): ReplyCard[] {
  type Plain = Extract<ReplyCard, { kind: 'reply' }>;
  const plain = (c: ReplyCard): c is Plain => c.kind === 'reply' && !c.earlier.length;
  let out = cards;
  for (const group of [cards.filter((c): c is Plain => plain(c) && c.unread && !kept(c)), cards.filter((c): c is Plain => plain(c) && kept(c))]) {
    if (group.length < COMPACT_MIN) continue;
    const oldest = Math.min(...group.map((c) => Date.parse(c.reply.filedAt) || Date.parse(c.reply.at)));
    if (!(now - oldest >= COMPACT_AFTER_MS)) continue;
    const folded = group.map((c) => c.reply);
    const compact: ReplyCard = { kind: 'compact', name: compactName(folded), replies: folded, unread: folded.some((r) => !r.acted) };
    const next: ReplyCard[] = [];
    let placed = false;
    for (const c of out) {
      if (group.includes(c as Plain)) { if (!placed) { next.push(compact); placed = true; } continue; }
      next.push(c);
    }
    out = next;
  }
  return out;
}

/** The messages of a request, in order. */
export function requestMessages(e: Pick<RequestEntry, 't' | 'r'>): OrgThreadMessage[] {
  const ids = new Set(e.r.messageIds);
  return e.t.messages.filter((m) => ids.has(m.id));
}

/**
 * The readable version of a request of his (threads_request_readable), while it is for his words as
 * they are now (its `of` is their mark, thread-readable.ts wordsMark), else none. Pure.
 */
export function readableOf(e: Pick<RequestEntry, 't' | 'r'>): ReadableVersion | null {
  const msgs = requestMessages(e);
  if (!msgs.length) return null;
  const head = msgs.find((m) => (m as OrgThreadMessage & { readable?: ReadableVersion }).readable) as (OrgThreadMessage & { readable?: ReadableVersion }) | undefined;
  const v = head?.readable;
  if (!v || typeof v.title !== 'string' || typeof v.summary !== 'string') return null;
  return v.of === wordsMark(msgs.map((m) => m.text).join('\n\n')) ? v : null;
}

/** An entry his Acknowledge names on the server (thread-answer-ack.ts ack_answers): his message, "opener" or "description", with its time as drawn. */
export interface AckSeen { id: string; at: string }

/** The entries the server's card holds now (thread-view.ts cardView `entries`): what an Acknowledge may name. */
export type LegacyEntry = Pick<CardEntry, 'kind' | 'at' | 'ackId'> & { exchange?: { messages: ReadonlyArray<{ id: string }> } };

/**
 * What the server reads when he acknowledges this card (threads-store.ts pressActs): the entry of the
 * server's card (`entries`, thread-view.ts cardView) that holds its newest reply's words: the exchange
 * of its answer, the first post, or the summary. The store then marks every reply of the request said
 * by then (thread-requests-write.ts stampRequest), so a card's Acknowledge reads it and the cards
 * before it in its request. Null when the server's card holds no entry for those words (read there
 * already, or a newer turn wrote over them): a later card's Acknowledge reads it. Without `entries`
 * (threads_reply_is_card off), the answer slot that holds the words. Pure.
 */
export function ackSeenOf(e: Pick<RequestEntry, 't' | 'r'>, c: ReplyCard, entries?: readonly LegacyEntry[]): AckSeen | null {
  if (c.kind === 'decision') return null;
  const x = c.kind === 'compact' ? c.replies[c.replies.length - 1]! : c.reply;
  const mine = new Set(e.r.messageIds);
  if (entries) {
    const hit = entries.find((y) => {
      if (x.from === 'opener') return y.kind === 'opener';
      if (x.from === 'summary') return y.kind === 'description' && y.at === x.at;
      return y.kind === 'exchange' && y.at === x.at && !!y.exchange?.messages.some((m) => mine.has(m.id));
    });
    return hit ? { id: hit.ackId ?? hit.kind, at: hit.at } : null;
  }
  if (x.from === 'opener') return e.t.opener && e.t.opener.at === x.at ? { id: 'opener', at: e.t.opener.at } : null;
  if (x.from === 'summary') return e.t.replyAt === x.at ? { id: 'description', at: x.at } : null;
  if (x.from === 'answer') {
    const m = requestMessages(e).find((y) => y.answer?.at === x.at);
    return m?.answer ? { id: m.id, at: m.answer.at } : null;
  }
  return null;
}

/** The replies one Acknowledge of `c` reads (the store's rule: every unread reply of the request said by its time). Pure. */
export function readByAck(r: ThreadRequestView, c: ReplyCard): string[] {
  const x = c.kind === 'compact' ? c.replies[c.replies.length - 1]! : c.kind === 'reply' ? c.reply : null;
  if (!x) return [];
  return r.replies.filter((y) => !y.acted && y.kind !== 'ask' && y.at <= x.at).map((y) => y.name);
}

/** What one Acknowledge sends: the replies by name, or for a request not numbered yet the old entry. */
export type AckPatch = OrgThreadPatch;

/**
 * The patch his Acknowledge of these replies sends. A numbered request names its replies
 * (threads-store.ts pressActs `replies`): exactly those are read, whatever the old read marks say (his
 * later message reads an answer there, so the old entry is often gone while the reply is unread), and
 * the server reads the old entries that hold the same words in the same write (thread-requests-ack.ts),
 * so the phone and the counts follow. A request not numbered yet (written before threads_requests)
 * names the entry of the server's card that holds its words (`legacy`, ackSeenOf), built by the one
 * builder of a read of answers (thread-card-ack.ts ackAnswersPatch), else nothing can be sent. Pure.
 */
export function ackPatchOf(e: Pick<RequestEntry, 'r'>, names: readonly string[], legacy: AckSeen | null): AckPatch | null {
  if (e.r.no !== undefined && names.length) return { ack_replies: names.map((name) => ({ req: e.r.no!, ...(e.r.node ? { node: e.r.node } : {}), name })) };
  return legacy ? { ...ackAnswersPatch([legacy]), ack_skip_stale: true } : null;
}

/** "Acknowledge n replies": the unread cards he can read here (not a decision), the names it reads and what it sends. Pure. */
export function ackAllOf(e: Pick<RequestEntry, 't' | 'r'>, cards: readonly ReplyCard[], entries?: readonly LegacyEntry[]): { n: number; names: string[]; patch: AckPatch } | null {
  // The one rule of a reply's own Acknowledge (thread-card-actions.ts replyAcks: none on a closed thread).
  const open = cards.filter((c) => c.kind !== 'decision' && replyAcks(e.t, { kind: (c.kind === 'compact' ? c.replies[c.replies.length - 1]! : c.reply).kind, unread: c.unread }));
  const n = open.reduce((k, c) => k + (c.kind === 'compact' ? c.replies.length : 1), 0);
  // Two cards at least: one card (a fold A(1,2,3) too) has its own Acknowledge, never a second key.
  if (open.length < 2) return null;
  const newest = open[open.length - 1]!;
  const names = e.r.no !== undefined ? open.flatMap(namesOf) : readByAck(e.r, newest);
  const patch = ackPatchOf(e, names, e.r.no !== undefined ? null : ackSeenOf(e, newest, entries));
  return patch ? { n, names, patch } : null;
}

/** Who made the request: "You", or where the node's first post came from. */
export function askedBy(e: Pick<RequestEntry, 't' | 'r'>, name: string): string {
  if (e.r.from === 'person') return 'You';
  const FROM: Record<string, string> = { mail: 'Mail', trigger: 'Trigger', task: 'A task', letter: 'A letter', cron: 'Cron' };
  return FROM[e.r.from] ?? name;
}

/** The request this one follows up (his words typed under another request's card: their `re`), as drawn ("#57"), or none. Pure. */
export function followUpOf(e: Pick<RequestEntry, 't' | 'r'>): string | null {
  const first = requestMessages(e)[0] as (OrgThreadMessage & { re?: string }) | undefined;
  const re = first?.re;
  if (!re) return null;
  for (const x of entriesOf(e.t)) {
    if (x.r.no === undefined || x.r.no === e.r.no) continue;
    if (re === 'opener' ? !x.r.messageIds.length : x.r.messageIds.includes(re)) return `#${x.r.no}`;
  }
  return null;
}

/** The requests that follow this one up, as drawn ("#58"). Pure. */
export function followUpsOf(e: Pick<RequestEntry, 't' | 'r'>): string[] {
  const no = requestNo(e.r);
  return no ? entriesOf(e.t).filter((x) => x.r.no !== e.r.no && followUpOf(x) === no).map((x) => `#${x.r.no}`) : [];
}

/** His messages that act on request `e` (`reactsTo`: a choice, a change of it, a plain reaction), in order. */
const reactionsTo = (e: Pick<RequestEntry, 't' | 'r'>) => e.t.messages.filter((x) => e.r.no !== undefined && (x as OrgThreadMessage & { reactsTo?: { req: number } }).reactsTo?.req === e.r.no);

/**
 * His final choice on a decision he answered: the words of his message that acted on it last (the
 * server sets `acted.at` to his newest answer: a Change answer overwrites it), or none. Pure.
 */
export function choiceOf(e: Pick<RequestEntry, 't' | 'r'>, reply: ThreadReply): string | null {
  if (reply.kind !== 'ask' || reply.acted?.how !== 'choice') return null;
  const m = reactionsTo(e).find((x) => x.at === reply.acted!.at);
  return m?.text.trim() || null;
}

/**
 * His earlier answers to a decision he changed since (Change answer): his messages acting on its
 * request after it was asked and before his final choice, oldest first. Pure.
 */
export function earlierChoicesOf(e: Pick<RequestEntry, 't' | 'r'>, reply: ThreadReply): string[] {
  if (reply.kind !== 'ask' || reply.acted?.how !== 'choice') return [];
  const final = reply.acted.at;
  return reactionsTo(e).filter((x) => x.at >= reply.at && x.at < final).map((x) => x.text.trim()).filter(Boolean);
}

/** One press of his, as the page keeps it for its Undo (useAckStay.tsx's FiledPress): the server's record, or the page's own (`local`) when the server read nothing of it. */
export interface PagePress { at: string; boxes: readonly string[]; local?: true }

/**
 * What the Undo of his Acknowledge takes back (main's rule, useAckStay.tsx pressRecordOf), from the
 * server's answer to it: its record of THIS press (the last of `saved.ackUndo` naming exactly `boxes`,
 * filed by this write: absent from `before`, the record times the thread held before the press), else
 * the page's own record of a press the server took reading nothing (it files no record then: what he
 * saw was read already, by his choice, or filed anew since), whose Undo writes nothing and puts the
 * card back. Never an older record of the same boxes (an old screen's press of the same message). Pure.
 */
export function pagePressOf(before: ReadonlySet<string>, saved: Pick<OrgThread, 'ackUndo'> | undefined, boxes: readonly string[], now: number): PagePress | undefined {
  if (!boxes.length) return undefined;
  const r = saved?.ackUndo?.at(-1);
  if (r && !before.has(r.at) && r.boxes.length === boxes.length && boxes.every((b) => r.boxes.includes(b))) return { at: r.at, boxes: [...r.boxes] };
  return { at: new Date(now).toISOString(), boxes: [...boxes], local: true };
}

/** The boxes the server records for the Acknowledge `patch` (threads-store.ts pressBoxesOf): its replies by name ("#57 A1"), else the old entries it names. Pure. */
export function patchBoxes(patch: OrgThreadPatch): string[] {
  if (patch.ack_replies?.length) return patch.ack_replies.map((x) => `${x.node ? `${x.node}#` : '#'}${x.req} ${x.name}`);
  return patch.ack_answers?.map((x) => x.id) ?? [];
}

/** The boxes the server records for his Acknowledge by reply name (threads-store.ts pressBoxesOf): one per reply, "#57 A1" (another node's: "node#57 A1"). */
export function pressBoxes(e: Pick<RequestEntry, 'r'>, names: readonly string[]): string[] {
  return e.r.no === undefined ? [] : names.map((n) => `${e.r.node ? `${e.r.node}#` : '#'}${e.r.no} ${n}`);
}
