/**
 * The three rules the server holds every Organize action to (experiment threads_organize), on the
 * file as the action's own locked write leaves it. They are code, never the prompt: a wrong answer of
 * the model, or a prompt he edited, cannot get past them. A write that breaks one throws
 * (OrganizeGuardError) and nothing is written.
 *
 *   1. Nothing is marked seen. Every read mark of the file is the same after the write as before it:
 *      each message's `readAt` and the acted marks of its replies (the request layer), each thread's
 *      `known`, `entriesRead`, `ackedAt`, `ackedResult` and `reactedAt`. A merge moves messages
 *      between threads: their marks are compared per message id, wherever the message lives after.
 *      And nothing he had not seen reads as seen after: a reply under a message that lands under an
 *      older known mark, or in front of a later word of his, on the card it was merged into; and the
 *      node's own words, which no message carries (a summary, a first post): every piece of words
 *      the card's own Acknowledge named before (thread-sweep.ts sweepUnseen, the ONE rule for
 *      unseen) is still named after, on the card those words are on now.
 *   2. A thread with a message that is still his is never closed, by the status each one has
 *      (thread-status5.ts holdsForHim, the one rule of every close Walnut makes by itself).
 *   3. A thread that waits on his decision is on neither side of a merge, as a proposal or applied:
 *      needs, options, a decision another task asks (askOwner), the task's own ask or one the node
 *      holds, a letter, a Board choice, a decision asked in a task (askedIn, what the node's view
 *      adds: thread-settle-run.ts extrasOf), and what the settled rule reads as a decision.
 *
 * guardWrite checks all three on any write, whichever action made it, so an action cannot forget one.
 * Pure but for the switches the card's view reads. tests/core/org/organize-guards.test.ts walks every
 * action of the registry with a model that answers the worst thing.
 */
import { sweepUnseen } from '../thread-sweep.js';
import { waitsOnHim } from '../thread-settle.js';
import { holdsForHim, type Status5Thread } from '../thread-status5.js';
import { summarySaysCarried } from '../thread-requests-replies.js';
import { asStored, mergeLoss, type MergeLoss } from '../thread-merge-keeps.js';
import { waitsOnHisDecision } from '../thread-one-matter.js';
import { ackAsMarks } from '../thread-answer-ack.js';
import { cardMessages, cardView, exchangesOf, inOneRead, sharedAnswers, unreadReplyOf } from '../thread-view.js';
import { withoutEarlier } from '../reply-earlier-of.js';
import { descriptionOf, earlierNoteOf, EARLIER_HEADS } from '../thread-reply-view.js';
import { filedOf, isFiled, type FirstPost } from '../thread-first-post-filed.js';
import { THREAD_REPLY_MAX } from '../thread-answer-max.js';
import type { OrgThread, ThreadsFile } from '../threads-model.js';
import { clause } from '../../../utils/format.js';
import type { GuardContext } from '../thread-settle-types.js';
export type { GuardContext } from '../thread-settle-types.js';

export const ORGANIZE_RULES = ['seen', 'unseen_closed', 'decision_merged'] as const;
export type OrganizeRule = typeof ORGANIZE_RULES[number];

/** The thread a refusal is about, and the message when it is about one: ids for a client, never in the sentence. */
export interface RefusedWhere { thread?: string; messageId?: string }

/**
 * A write of an Organize action that broke one of the three rules: nothing was written. Its message
 * is a sentence for a person (a thread by its title, never an id); `where` carries the ids.
 */
export class OrganizeGuardError extends Error {
  readonly code = 'organize_refused';
  readonly status = 409;
  constructor(readonly rule: OrganizeRule, message: string, readonly where: RefusedWhere = {}) {
    super(message);
    this.name = 'OrganizeGuardError';
  }
}

const TITLE_SAID_MAX = 60;
const oneLine = (s: string | undefined): string => (s ?? '').replace(/\s+/g, ' ').trim();

/** A thread as a sentence names it: its title in quotes, cut to TITLE_SAID_MAX; "this thread" with none. Pure. */
export function titleSaid(t: { title?: string } | undefined): string {
  const title = oneLine(t?.title);
  if (!title) return 'this thread';
  return `"${title.length > TITLE_SAID_MAX ? `${title.slice(0, TITLE_SAID_MAX - 1).trimEnd()}…` : title}"`;
}

type File = Pick<ThreadsFile, 'taskId' | 'threads'>;

/** Rule 3's reading: why `t` waits on his decision, or null. `file`: the file it is in. Pure. */
export function decisionHold(t: OrgThread, file: File, ctx: GuardContext): string | null {
  const x = ctx.extras?.get(t.id);
  if (t.state === 'needs') return 'it waits on your decision';
  if (t.options?.length) return 'it holds choices for you';
  if (t.askOwner) return 'a task asks you its decision';
  if (t.reportAsk || x?.heldAsk || (t as { heldAsk?: unknown }).heldAsk) return 'it holds a question to you';
  if (t.letter || (t.opener?.from === 'letter' && !!t.opener.ref)) return 'it holds a letter';
  if (t.choice) return 'it holds a Board choice';
  if (x?.askedIn || (t as { askedIn?: unknown }).askedIn) return 'its decision is asked in a task';
  if (waitsOnHisDecision(t)) return 'it waits on your decision';
  const stay = waitsOnHim(t, file as ThreadsFile, { now: ctx.now, ...(ctx.tasks ? { tasks: ctx.tasks } : {}), ...(ctx.extras ? { extras: ctx.extras } : {}) });
  return stay === 'decision' || stay === 'needs' ? 'it waits on your decision' : null;
}

/** One piece of words on a card he has not seen, as its Acknowledge names it, with the words its box draws. */
export interface UnseenWords { id: string; at: string; words: string; /** The entry's own words and its earlier note, paragraph by paragraph (a note may hold two cards' words, joined by a merge). */ parts?: string[]; /** Those of `parts` that end a text the box holds up to its limit (THREAD_REPLY_MAX): the store cut it there, with a mark or with none. */ cutAt?: string[] }

/** The paragraphs of a box's words, each on one line: an earlier note's head is no words of a card, nor is a cut's mark standing alone. */
function paragraphs(text: string | undefined): string[] {
  return (text ?? '').replace(EARLIER_HEADS, '\n\n').split(/\n\s*\n/).map(oneLine).filter((p) => p && p !== '\u2026');
}
/** One paragraph is the other, whole; or the one that was cut (its mark at the end, after words) is the other's beginning. */
function sameParagraph(a: string, b: string): boolean {
  const cut = (x: string, y: string) => { const head = x.endsWith('\u2026') ? x.slice(0, -1).trimEnd() : ''; return !!head && y.startsWith(head); };
  return a === b || cut(a, b) || cut(b, a);
}

/** Room a box's own marks take beside its words: the earlier note's head and the lines between. */
const BOX_MARKS = 40;
/**
 * The paragraphs where the store cut a box's words at its limit (clipTo's mark, or a bare slice of
 * a note: thread-merge-carry.ts): the last of each text that fills the limit alone, and the last of
 * the box when its texts fill it together.
 */
function cutParagraphs(...texts: Array<string | undefined>): { cutAt?: string[] } {
  const said = texts.map((x) => (x ?? '').trim()).filter(Boolean);
  const full = said.filter((x) => x.length >= THREAD_REPLY_MAX - 2);
  const together = said.reduce((n, x) => n + x.length, 0) >= THREAD_REPLY_MAX - BOX_MARKS ? said.slice(-1) : [];
  const cut = [...new Set([...full, ...together].flatMap((x) => paragraphs(x).slice(-1)))];
  return cut.length ? { cutAt: cut } : {};
}

const NODE_WORDS: ReadonlySet<string> = new Set(['opener', 'description']);

/**
 * The words on `t` he has not seen, by the ONE rule for unseen (thread-sweep.ts sweepUnseen), each
 * with what its box draws (the entry's words, the earlier note it keeps; an older summary under a
 * newer answer by its own words). As an open card: a close hides nothing from this. Pure but for the
 * switches the card's view reads.
 */
export function unseenWordsOf(t: OrgThread, now: number, shared: ReadonlySet<string>): UnseenWords[] {
  const open = t.closed ? { ...t, closed: undefined } as OrgThread : t;
  return inOneRead(() => {
    const named = sweepUnseen(open, now, shared);
    if (!named.length) return [];
    const live = cardMessages(open, now);
    const entries = cardView(live === open.messages ? open : { ...open, messages: live }, shared, { reply: true }).entries ?? [];
    return named.map((u) => {
      const e = entries.find((x) => (x.ackId ?? x.kind) === u.id && x.at === u.at);
      if (e) return { id: u.id, at: u.at, words: oneLine(`${e.text} ${e.earlier ?? ''}`), parts: [...paragraphs(e.text), ...paragraphs(e.earlier)], ...cutParagraphs(e.text, e.earlier) };
      const under = u.id === 'description' ? entries.find((x) => x.previous?.at === u.at) : undefined;
      // An older summary drawn under a newer answer: its own words, paragraph by paragraph as a box of its own would give them.
      return { id: u.id, at: u.at, words: oneLine(under?.previous?.text), ...(under?.previous ? { parts: paragraphs(under.previous.text), ...cutParagraphs(under.previous.text) } : {}) };
    });
  });
}

/** Every read mark of a file, and the words he has not seen, as rule 1 compares them. */
export interface ReadMarks {
  /** Per message id: its `readAt` and the acted marks of its replies. */
  messages: Map<string, string>;
  /** Per thread id: `known`, `entriesRead`, `ackedAt`, `ackedResult`, `reactedAt`, and the acted marks of its first post's replies. */
  threads: Map<string, string>;
  /** Message ids whose exchange holds a reply for him he has not read. */
  unseen: Set<string>;
}

const acted = (replies: ReadonlyArray<{ name: string; acted?: unknown }> | undefined): unknown =>
  (replies ?? []).map((r) => [r.name, r.acted ?? null]);

/** The read marks of `file`. Pure. */
export function readMarks(file: File): ReadMarks {
  const out: ReadMarks = { messages: new Map(), threads: new Map(), unseen: new Set() };
  inOneRead(() => {
    for (const t of file.threads) {
      out.threads.set(t.id, JSON.stringify([t.known ?? null, t.entriesRead ?? null, t.ackedAt ?? null, t.ackedResult ?? null, t.reactedAt ?? null, acted(t.opener?.replies)]));
      // His Acknowledge of the card as the mark a merge makes of it on each answer (thread-answer-ack.ts ackAsMarks): the same read, never a new one.
      for (const m of ackAsMarks(t).messages) {
        const mark = JSON.stringify([m.readAt ?? null, acted(m.replies)]);
        // An id the file holds twice (never written by Walnut): both marks, in the file's order.
        out.messages.set(m.id, out.messages.has(m.id) ? `${out.messages.get(m.id)}\n${mark}` : mark);
      }
      // As an open card: whether a reply is read never depends on the close being checked.
      const open = t.closed ? { ...t, closed: undefined } as OrgThread : t;
      for (const x of exchangesOf(open)) if (unreadReplyOf(x)) for (const m of x.messages) out.unseen.add(m.id);
    }
  });
  return out;
}

const mergedNow = (before: OrgThread | undefined, after: OrgThread): boolean => !!after.mergedInto && !before?.mergedInto;

/** What a merge refused by rule 1 would do, by the titles of the two threads. */
const LOSS_SAID: Record<MergeLoss['what'], (from: string, into: string) => string> = {
  gone: (from, into) => `a message of ${from} or ${into} would be on neither thread.`,
  status: (from, into) => `a message of ${from} or ${into} would no longer read as you left it.`,
  copy: (from, into) => `words of ${from} or ${into} would stand on the thread twice.`,
};

/**
 * The three rules on one write: `before` the file under the lock, `after` what the action would
 * write. Throws OrganizeGuardError for the first rule broken; returns for a write that keeps all three.
 */
export function guardWrite(before: File, after: File, ctx: GuardContext): void {
  if (before === after) return;
  if (ctx.taken?.size) {
    const taken = ctx.taken;
    // Never gone, never other words: each is, word for word, the first post of a thread this write reshapes, a reply under it, or what a merge filed of the summary it has again.
    const cards = after.threads.filter((t) => ctx.reshaped?.has(t.id) && !t.closed);
    const posts = cards.filter((t) => t.opener?.text).flatMap((t) => filedOf(t.opener as FirstPost)), summaries = cards.map((t) => summarySaysCarried(t, after.threads));
    type Held = { replies?: Array<{ id?: string; at?: string; text?: string; from?: string; carried?: unknown; acted?: unknown }> };
    const first = (r: NonNullable<Held['replies']>[number]): boolean => !!r.id && taken.has(r.id) && (posts.some((p) => isFiled(r, p)) || summaries.some((says) => says(r)));
    const without = <X extends Held>(x: X): X => (x.replies?.some(first) ? { ...x, replies: x.replies.filter((r) => !first(r)) } : x);
    const found = new Set(before.threads.flatMap((t) => [t.opener as Held | undefined, ...t.messages as Held[]]).flatMap((x) => (x?.replies ?? []).filter(first).map((r) => r.id!)));
    for (const id of taken) if (!found.has(id)) throw new OrganizeGuardError('seen', 'Not written: a reply would be gone from the node\'s threads. Organize removes no message.', {});
    before = { ...before, threads: before.threads.map((t) => {
      const [messages, opener] = [t.messages.map((m) => without(m as Held) as typeof m), t.opener ? without(t.opener as Held) as typeof t.opener : undefined];
      return messages.some((m, i) => m !== t.messages[i]) || opener !== t.opener ? { ...t, messages, ...(opener ? { opener } : {}) } : t;
    }) };
  }
  const was = new Map(before.threads.map((t) => [t.id, t] as const));
  const shared = sharedAnswers(before.threads);
  /** The cards this write took away as cards on purpose: each merged into another. */
  const gone = new Set<string>();
  /** The cards one was merged into. */
  const joined = new Set<string>();
  let stored: File | undefined;
  for (const t of after.threads) {
    const b = was.get(t.id);
    if (!b) continue;
    if (mergedNow(b, t)) {
      gone.add(t.id);
      // Rule 3: neither the card that moved nor the one it went into waits on his decision.
      const into = was.get(t.mergedInto!.id);
      for (const side of [b, into]) {
        const why = side ? decisionHold(side, before, ctx) : null;
        if (why) throw new OrganizeGuardError('decision_merged', `Not merged: the thread ${titleSaid(side)} stays as it is, ${clause(why)}. A thread that waits on your decision is never merged by Organize.`, { thread: side!.id });
      }
      // Rule 1 for the two of them: each message stands on the one that stays, its own words and its own status.
      const kept = into ? (stored ??= asStored(before, after, ctx.now)).threads.find((x) => x.id === into.id) : undefined;
      const loss = into && kept ? mergeLoss(b, into, kept, ctx.now) : { what: 'gone' as const };
      if (loss) throw new OrganizeGuardError('seen', `Not merged: ${LOSS_SAID[loss.what](titleSaid(b), titleSaid(into))}`, { thread: b.id });
      joined.add(t.mergedInto!.id);
      continue;
    }
    // Rule 2: a card closed by this write held nothing he had not seen.
    if (!b.closed && t.closed && !t.movedTo && holdsForHim(b as unknown as Status5Thread, ctx.now)) {
      throw new OrganizeGuardError('unseen_closed', `Not closed: the thread ${titleSaid(b)} holds words you have not seen. Organize never closes such a thread.`, { thread: b.id });
    }
  }
  // Rule 1: every read mark as it was, per message wherever it lives now, per thread that is still a card.
  const marksBefore = readMarks(before);
  const marksAfter = readMarks(after);
  const home = new Map<string, OrgThread>();
  for (const t of before.threads) for (const m of t.messages) if (!home.has(m.id)) home.set(m.id, t);
  const seen = (what: string, t: OrgThread | undefined, messageId?: string): OrganizeGuardError =>
    new OrganizeGuardError('seen', `Not written: ${what} Organize marks nothing as seen.`, { ...(t ? { thread: t.id } : {}), ...(messageId ? { messageId } : {}) });
  for (const [id, mark] of marksBefore.messages) {
    const now = marksAfter.messages.get(id);
    const t = home.get(id);
    if (now === undefined) throw new OrganizeGuardError('seen', `Not written: a message of the thread ${titleSaid(t)} would be gone from the node's threads. Organize removes no message.`, { ...(t ? { thread: t.id } : {}), messageId: id });
    if (now !== mark) throw seen(`the read mark of a message on the thread ${titleSaid(t)} would change.`, t, id);
  }
  for (const [id, mark] of marksBefore.threads) {
    if (gone.has(id) || ctx.reshaped?.has(id)) continue;
    const now = marksAfter.threads.get(id);
    // A thread no longer in the file was dropped by the store's own upkeep, never read.
    if (now !== undefined && now !== mark) throw seen(`a read mark of the thread ${titleSaid(was.get(id))} would change.`, was.get(id));
  }
  for (const id of marksBefore.unseen) {
    if (!marksAfter.unseen.has(id)) throw seen(`a reply on the thread ${titleSaid(home.get(id))}, which you have not seen, would read as seen.`, home.get(id), id);
  }
  unseenWordsKept(before, after, ctx, new Set([...gone, ...joined]));
}

/**
 * Rule 1 on the words themselves, by the ONE rule for unseen: every piece of words a card's own
 * Acknowledge named before the write is still named after it. A reply under a message of his, by
 * that message, on whichever card holds it now; the node's own words (a summary, a first post: no
 * message carries them), by what they say, on the same card. A card this write closed is rule 2's; the
 * cards of a merge (`merged`) are held message by message (thread-merge-keeps.ts mergeLoss).
 */
function unseenWordsKept(before: File, after: File, ctx: GuardContext, merged: ReadonlySet<string>): void {
  const sharedBefore = sharedAnswers(before.threads);
  const sharedAfter = sharedAnswers(after.threads);
  const now = new Map(after.threads.map((t) => [t.id, t] as const));
  /** Per card after the write: what its Acknowledge names, read once. */
  const named = new Map<string, UnseenWords[]>();
  const namedOn = (t: OrgThread): UnseenWords[] => {
    let hit = named.get(t.id);
    if (!hit) { hit = unseenWordsOf(t, ctx.now, sharedAfter); named.set(t.id, hit); }
    return hit;
  };
  let pairs: Array<{ before: OrgThread; after: OrgThread }> | undefined;
  const reshapedPairs = () => (pairs ??= [...(ctx.reshaped ?? [])].flatMap((id) => { const [x, y] = [before.threads.find((t) => t.id === id), now.get(id)]; return x && y ? [{ before: x, after: y }] : []; }));
  let byMessage: Set<string> | undefined;
  const messagesNamed = (): Set<string> => (byMessage ??= new Set(after.threads.filter((t) => !t.mergedInto && !t.movedTo).flatMap((t) => namedOn(t).filter((u) => !NODE_WORDS.has(u.id)).map((u) => u.id))));
  for (const b of before.threads) {
    // What a closed card, a pointer or a merged record holds is on no card of his; the two cards of a merge are held message by message (mergeLoss).
    if (b.closed || b.movedTo || b.mergedInto || merged.has(b.id)) continue;
    const was = unseenWordsOf(b, ctx.now, sharedBefore);
    if (!was.length) continue;
    const dest = now.get(b.id);
    // Closed by this write: rule 2 refused it above when it held anything unseen.
    if (dest?.closed && !dest.mergedInto) continue;
    for (const u of was) {
      if (!NODE_WORDS.has(u.id)) {
        if (!messagesNamed().has(u.id)) throw new OrganizeGuardError('seen', `Not written: a reply on the thread ${titleSaid(b)}, which you have not seen, would read as seen. Organize marks nothing as seen.`, { thread: b.id, messageId: u.id });
        continue;
      }
      const own = oneLine(withoutEarlier(u.words));
      if (!own) continue;
      if (dest && ctx.reshaped?.has(b.id) ? !keptAmong(u, after.threads, reshapedPairs(), namedOn, ctx.elsewhere) : !dest || !namedOn(dest).some((a) => a.words.includes(own))) {
        throw new OrganizeGuardError('seen', `Not written: words of the thread ${titleSaid(b)} you have not seen would read as seen, or be gone. Organize marks nothing as seen.`, { thread: b.id });
      }
    }
  }
}

/** The marks of a card that say what he read of its own words (its known mark aside: a write that takes messages out re-points it). */
const ownMarks = (t: OrgThread): unknown[] => [t.entriesRead?.opener, t.entriesRead?.description, t.ackedAt, t.ackedResult, t.reactedAt];
/** `after` says no more read of its own words than `before` did: each mark as it was, or gone back to an earlier one. */
const readsNoMore = (before: OrgThread, after: OrgThread): boolean => {
  const was = ownMarks(before);
  return ownMarks(after).every((m, i) => m === undefined || m === null || JSON.stringify(m) === JSON.stringify(was[i]) || (typeof m === 'string' && typeof was[i] === 'string' && m < (was[i] as string)));
};

/**
 * Rule 1 for the node's words on a card this write reshapes on purpose (GuardContext.reshaped: a
 * split back out of a merge). The merge put two cards' words in one box, so the box read as unseen
 * whole while one card's words in it were unseen; the split back puts each card's words back on its
 * own card. Each paragraph of the box (its own words, its earlier note, which may hold two cards'
 * words joined) must then be either still named
 * as unseen on a card of the node, paragraph for paragraph, or held by one of the reshaped cards as
 * its own words under the read marks that card had (the kept card's before the write, the returning
 * card's as its record kept them): words he had read before the merge read as read again, by the
 * marks he left himself, and no part is gone. `elsewhere`: cards of another node that hold words of it (GuardContext).
 */
function keptAmong(u: UnseenWords, cards: readonly OrgThread[], reshaped: ReadonlyArray<{ before: OrgThread; after: OrgThread }>, namedOn: (t: OrgThread) => UnseenWords[], elsewhere: readonly OrgThread[] = []): boolean {
  // Any card of the node: after an earlier split back the box may still hold, as its note, words whose own card is back already.
  const homes = cards.filter((t) => !t.closed && !t.movedTo && !t.mergedInto);
  const named = homes.flatMap((t) => namedOn(t).flatMap((a) => a.parts ?? [a.words]));
  // A reshaped card's own words, under the read marks it had: the kept card's as it stood before the write, the
  // returning card's as its record kept them at the merge (he read them on that card, before they were one box).
  const texts = [...reshaped.filter(({ before, after }) => !after.closed && readsNoMore((before.mergeKept?.from ?? before) as OrgThread, after)).map(({ after }) => after), ...elsewhere]
    .flatMap((after) => [after.reply, descriptionOf(after), earlierNoteOf(after), after.opener?.text]);
  const held = texts.flatMap(paragraphs);
  // A paragraph the box cut at its limit is the beginning of the words it was cut from, with a mark or with none:
  // by the limit itself (UnseenWords.cutAt), never by a beginning two cards happen to share.
  const cutOf = (p: string, w: string): boolean => !!u.cutAt?.includes(p) && w.startsWith(p.endsWith('\u2026') ? p.slice(0, -1).trimEnd() : p);
  const same = (w: string, p: string): boolean => sameParagraph(w, p) || cutOf(p, w);
  return (u.parts ?? paragraphs(withoutEarlier(u.words))).every((p) => named.some((w) => same(w, p)) || held.some((w) => same(w, p)));
}

/** What an action's write hands back, as threads-store.ts writeThreadsFor takes it. */
type Written<R> = { file: ThreadsFile; out: R; changed?: { kind: 'opened' | 'updated' | 'merged'; threadId: string } | { kind: 'swept' } };

/**
 * An action's write of a node's threads, under the node's lock, held to the three rules on the file
 * as it is then: `mutate` runs on the current file and what it returns is checked before it is
 * written. Throws OrganizeGuardError, nothing written, when a rule is broken.
 */
export async function guardedWrite<R>(taskId: string, ctx: GuardContext, mutate: (cur: ThreadsFile) => Written<R>): Promise<R> {
  const { writeThreadsFor } = await import('../threads-store.js');
  return writeThreadsFor(taskId, (cur) => {
    const r = mutate(cur);
    guardWrite(cur, r.file, ctx);
    // What the action's write tells the pages (`changed`) goes on as the action said it.
    return { file: r.file, out: r.out, ...(r.changed ? { changed: r.changed } : {}) };
  });
}
