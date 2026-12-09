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
 *   newest holding words one quiet line. A newer answer replaces the answers before it: the new one
 *   is the card, the old ones fold under its Earlier. Unread cards left for COMPACT_AFTER_MS fold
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
import type { CardEntry } from '../../../../src/core/org/thread-card-entries';
import { FOR_INFO_LABEL, THREAD_GROUP_LABELS } from '@open-walnut/thread-groups';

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
function drawnHere(t: OrgThread, now: number): boolean {
  if (t.owner || t.mergedInto || t.movedTo) return false;
  if (!t.messages.length && !t.opener) return false;
  if (t.snoozed && !t.closed && Date.parse(t.snoozed.until) > now) return false;
  return true;
}

/** The requests of a thread as the screen keys them. Pure. */
export function entriesOf(t: OrgThread): RequestEntry[] {
  return requestsOf(t as unknown as RequestThread).map((r, i) => ({ t, r, i, key: entryKey(t, r, i) }));
}

/** The newest time anything happened on a request: its words or its newest reply. */
const lastAt = (r: ThreadRequestView): string => r.replies.reduce((m, x) => (x.at > m ? x.at : m), r.at);

/**
 * The node's requests in their groups, each group's threads newest first, each thread's requests in
 * its own order. `placed`: a request's group held by the page's stay (useRequestStay.ts). Pure.
 */
export function requestGroups(threads: readonly OrgThread[], now: number, placed?: ReadonlyMap<string, RequestStatus>): RequestGroups {
  const out: RequestGroups = { needs: [], fyi: [], working: [], done: [] };
  const newest = new Map<ThreadInGroup, string>();
  for (const t of threads) {
    if (!drawnHere(t, now)) continue;
    const entries = entriesOf(t);
    const by = new Map<RequestStatus, RequestEntry[]>();
    for (const e of entries) {
      const g = placed?.get(e.key) ?? e.r.status;
      (by.get(g) ?? by.set(g, []).get(g)!).push(e);
    }
    for (const [g, list] of by) {
      const row: ThreadInGroup = { t, requests: list, elsewhere: entries.length - list.length };
      newest.set(row, list.reduce((m, e) => { const a = lastAt(e.r); return a > m ? a : m; }, ''));
      out[g].push(row);
    }
  }
  for (const g of REQUEST_GROUPS) out[g].sort((a, b) => newest.get(b)!.localeCompare(newest.get(a)!) || a.t.id.localeCompare(b.t.id));
  return out;
}

/** How many requests each group holds. Pure. */
export function groupCounts(groups: RequestGroups): Record<RequestStatus, number> {
  const out = { needs: 0, fyi: 0, working: 0, done: 0 } as Record<RequestStatus, number>;
  for (const g of REQUEST_GROUPS) out[g] = groups[g].reduce((n, x) => n + x.requests.length, 0);
  return out;
}

/** A card under a request. */
export type ReplyCard =
  /** One reply; `earlier`: the answers this one replaced, oldest first. */
  | { kind: 'reply'; name: string; reply: ThreadReply; earlier: ThreadReply[]; unread: boolean }
  /** Unread replies folded into one: drawn with the newest's words, the originals one click away. */
  | { kind: 'compact'; name: string; replies: ThreadReply[]; unread: true }
  /** The decision the request asks him; `open`: it still waits on him. */
  | { kind: 'decision'; name: string; reply: ThreadReply; open: boolean; unread: boolean };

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

/**
 * The cards of one request. `keep`: names of replies he acted on in this stay (drawn where they
 * were, greyed); `now`: the time that decides a fold (the stay holds it still). Pure.
 */
export function requestCards(r: ThreadRequestView, now: number, keep: ReadonlySet<string> = new Set()): RequestCards {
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
      all.push({ kind: 'decision', name: x.name, reply: x, open: i === openAsk, unread: i === openAsk || unread(x) });
      lastCardAt = x.at;
      continue;
    }
    if (x.kind === 'answer') {
      // A newer answer replaces the answers before it: they fold under its Earlier.
      const prev = all.findIndex((c) => c.kind === 'reply' && c.reply.kind === 'answer');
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
  const kept = (c: ReplyCard) => namesOf(c).some((n) => keep.has(n));
  const inSight = all.filter((c) => c.unread || kept(c));
  const read = all.filter((c) => !c.unread && !kept(c));
  return { cards: foldUnread(inSight, now), read, holding };
}

/** Unread reply cards left COMPACT_AFTER_MS: one card A(1,2,3) in the place of the first. A decision never folds. */
function foldUnread(cards: ReplyCard[], now: number): ReplyCard[] {
  const plain = cards.filter((c): c is Extract<ReplyCard, { kind: 'reply' }> => c.kind === 'reply' && !c.earlier.length);
  if (plain.length < COMPACT_MIN) return cards;
  const oldest = Math.min(...plain.map((c) => Date.parse(c.reply.filedAt) || Date.parse(c.reply.at)));
  if (!(now - oldest >= COMPACT_AFTER_MS)) return cards;
  const folded = plain.map((c) => c.reply);
  const compact: ReplyCard = { kind: 'compact', name: compactName(folded), replies: folded, unread: true };
  const out: ReplyCard[] = [];
  let placed = false;
  for (const c of cards) {
    if (plain.includes(c as Extract<ReplyCard, { kind: 'reply' }>)) { if (!placed) { out.push(compact); placed = true; } continue; }
    out.push(c);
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
  const open = cards.filter((c) => c.unread && c.kind !== 'decision');
  const n = open.reduce((k, c) => k + (c.kind === 'compact' ? c.replies.length : 1), 0);
  if (n < 2) return null;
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
