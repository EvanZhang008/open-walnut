/**
 * A card that keeps a decision he has not made (undecided.ts) is served as the card that asks it. Stored, a plain answer of the
 * agent leaves it `answered`, with no options and the answer's words as its summary; every reader had to know the kept message
 * beside that. The installed phone app does not: it draws choices only from a card in `needs`, so he read "Needs you" with
 * nothing to choose (2026-12-26). So the threads routes serve what is true for him (org-threads-v1.ts shapeAnswer, the one
 * place): `needs`, with the newest such question's own words, choices, id and time. Storage never holds this shape.
 *
 * The web tells the two apart (the agent's newer words keep a box and an Acknowledge of their own), so a page's answer carries
 * what is stored under `storedAs`, and the web's door reads the card by it (web/src/api/org-threads.ts asStored). Pure, browser-safe.
 */
import { shownAskId, withAskId } from './ask-id-words.js';
import { choicesIn, choicesOf } from './thread-ask-choices.js';
import { markOf, type HeldKind } from './held-marks.js';
import { itemAsked } from './thread-picked.js';
import { askStands, isPointerThread, type ThreadReply } from './thread-requests.js';
import type { OrgThread } from './thread-types.js';
import { threadAskText } from './thread-view.js';
import { cardSays } from './thread-said.js';

/** `r` asks him now: it stands (askStands), and is not an earlier wording of it. Asked again under one id, only the last wording waits, as standingAsk has it. Pure. */
export const asksNow = (r: ThreadReply, beside: readonly ThreadReply[], t: object): boolean => askStands(r, t as Parameters<typeof askStands>[1]) && !beside.some((x) => x !== r && x.kind === 'ask' && x.askId === r.askId && x.at > r.at);

type Holder = { id?: string; replies?: ThreadReply[] };
type Card = { state?: string; closed?: unknown; messages?: unknown; opener?: unknown; movedTo?: unknown; mergedInto?: unknown; heldAsk?: unknown; askedIn?: unknown; letter?: unknown; choice?: unknown };

/** The questions stored on `t` that still stand, each with the message it was put under. Pure. */
export function standingQuestions(t: Card): Array<{ r: ThreadReply; under: string }> {
  return [...(t.opener ? [{ ...(t.opener as Holder), id: 'opener' }] : []), ...((t.messages ?? []) as Holder[])]
    .flatMap((m) => (m.replies ?? []).filter((r) => r.kind === 'ask' && !!m.id && asksNow(r, m.replies!, t)).map((r) => ({ r, under: m.id! })));
}

/** The question `t` keeps open while it stands in another state, the newest: what it asks him now. None where a task's question it holds asks, or another task does. A letter or a Board choice asks by itself only while the thread waits (needs): out of it, its question is one the thread keeps like any other, `item` saying whose it is (2026-12-27: such a card said Needs you, with nothing to answer it). Pure. */
export function keptQuestion(t: Card): { r: ThreadReply; under: string; item?: HeldKind } | undefined {
  if (t.closed || t.movedTo || t.mergedInto || t.state === 'needs' || t.askedIn || t.heldAsk || !Array.isArray(t.messages) || isPointerThread(t as never)) return undefined;
  const newest = standingQuestions(t).sort((a, b) => b.r.at.localeCompare(a.r.at))[0], item = newest && itemAsked(t as never, newest.r);
  return newest && (item ? { ...newest, item } : newest);
}

/**
 * The question `t` asks him now as it is stored, with what it is under (`opener`: the first post): the one it keeps while it stands in another
 * state, else the one it names (its task's, while it shows that), as put last; with no name, the newest with none that he has not answered. THE
 * reading of where a decision was asked. A thread goes on naming its own question once he answered it, so that name is never read before a
 * question it keeps: read first, the open one was drawn in the Request of the answered one. A question his task asks again keeps its name too: while
 * the report holds it, one he answered before it was put is not it, or the page takes both for one. None where nothing stored is it. Pure.
 */
export function askedUnder(t: Card & { askId?: string; reportAsk?: { id: string; at?: string } }): { r: ThreadReply; under: string } | undefined {
  const kept = keptQuestion(t);
  if (kept) return { r: kept.r, under: kept.under };
  const held = t.heldAsk ? t.reportAsk : undefined, id = t.heldAsk ? held?.id : t.askId;
  const before = (r: ThreadReply): boolean => !!held?.at && !!r.acted && r.acted.at < held.at;
  const its = [...(t.opener ? [{ ...(t.opener as Holder), id: 'opener' }] : []), ...((t.messages ?? []) as Array<Holder & { reactsTo?: unknown }>).filter((m) => !m.reactsTo)]
    .flatMap((m) => (m.replies ?? []).filter((r) => r.kind === 'ask' && !!m.id && (id ? r.askId === id && !before(r) : !r.askId && !r.acted)).map((r) => ({ r, under: m.id! })));
  return its.reduce<(typeof its)[number] | undefined>((last, x) => (last && last.r.at > x.r.at ? last : x), undefined);
}

/** The thread left needs and keeps the question of its live letter or Board choice: his words into the thread answer that item still. Pure. */
export const keepsItem = (t: object, kind: HeldKind): boolean => keptQuestion(t)?.item === kind;

/** What is stored where the served card says something else; null: nothing is. */
export type StoredAs = Record<string, unknown>;

type Kept = NonNullable<ReturnType<typeof keptQuestion>>;
/** The question `t` keeps that asks him now: what it is served as, and what every other place says waits on it (waitingDecision, below). While the agent has words of his to read (`working`) it is the agent's move, as stored: only a decision marked as left open (undecided.ts) still asks him then. Pure. */
export function keptAsked(t: object): Kept | undefined {
  const kept = keptQuestion(t as Card);
  return kept && (kept.r.undecided || (t as Card).state !== 'working') && (kept.r.ask?.trim() || kept.r.text.trim()) ? kept : undefined;
}

/** The choices of a question `t` keeps: its own, else those of the item that asks it. Pure. */
export function choicesAsked(t: object, { r, item }: Pick<Kept, 'r' | 'item'>): ReturnType<typeof choicesOf> {
  const own = choicesOf(r);
  return item && !own.length ? choicesIn(markOf(t as never, item) as Parameters<typeof choicesIn>[0]) : own;
}

/** `t` as it is served: asking the question it keeps, `storedAs` beside it; `t` itself when it keeps none. Pure. */
export function servedAsking<T extends object>(t: T): T {
  const kept = keptAsked(t);
  if (!kept) return t;
  // A question put in its message's words alone has no line of its own (`ask`), as on a card stored in needs: said as one it would stand twice.
  const { r } = kept, ask = r.ask?.trim() || undefined;
  // The question's own id in each: the app keeps a pressed choice's keys off by its ids, and the next question may offer the same words.
  const options = choicesAsked(t, kept).map((c, i) => ({ ...c, id: `${r.id ?? r.at}-${c.id ?? i + 1}` }));
  const says: Record<string, unknown> = {
    state: 'needs', ask, askId: r.askId, askIdByWords: undefined, needsAt: r.at, options: options.length ? options : undefined,
    userKind: r.userKind, leavesHere: r.leavesHere,
    // A card listed above its task names its decision here too (thread-popup.ts), which an answer sends back.
    ...('ask_id' in t ? { ask_id: r.askId } : {}),
    // What says whose words the summary is speaks of the later answer.
    reply: r.text.trim() || undefined, replyAt: r.at, replyIs: undefined, reply_of: undefined,
  };
  const was = t as unknown as Record<string, unknown>, out: Record<string, unknown> = { ...was }, storedAs: StoredAs = {};
  for (const [key, value] of Object.entries(says)) {
    if (JSON.stringify(was[key]) === JSON.stringify(value)) continue;
    storedAs[key] = was[key] ?? null;
    if (value === undefined) delete out[key]; else out[key] = value;
  }
  return { ...out, storedAs } as T;
}

/** A served card as it is stored (servedAsking undone); the same object when it says nothing of it. Pure. */
export function asStored<T extends object>(t: T): T {
  const { storedAs, ...out } = t as Record<string, unknown> & { storedAs?: StoredAs };
  if (!storedAs) return t;
  for (const [key, value] of Object.entries(storedAs)) { if (value === null) delete out[key]; else out[key] = value; }
  return out as T;
}

/** An answer with `f` on its thread and on each thread of its list; the same answer when nothing changes. Pure but for `f`. */
export function onThreads<B>(body: B, f: (t: object) => object): B {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return body;
  const b = body as { thread?: unknown; threads?: unknown }, one = (t: unknown) => (t && typeof t === 'object' && Array.isArray((t as Card).messages) ? f(t) : t);
  const thread = one(b.thread), threads = Array.isArray(b.threads) ? b.threads.map(one) : b.threads;
  const same = thread === b.thread && (!Array.isArray(threads) || threads.every((t, i) => t === (b.threads as unknown[])[i]));
  return same ? body : { ...body, ...(b.thread !== undefined ? { thread } : {}), ...(b.threads !== undefined ? { threads } : {}) };
}

/*
 * The decision that waits on a card: the one answer to "what does this card ask him", for every place that says it (his Needs you
 * and its counts, a task that waits on the same decision, a push, the lists agents read, the reflection).
 *
 * 2026-12-27: an agent put a decision on a card, then answered another request there. The decision stayed his, but stored the card
 * says that later answer (`reply`), and each reader of the stored card took it for the question: "Waiting on: the same decision in
 * ...: <the later answer>". So no reader takes the question off a card's `ask`, `reply`, `options` or `needsAt` itself
 * (tests/core/org/waiting-decision-readers-guard.test.ts): it is the card's own while it waits (needs), else the question it keeps,
 * the newest of several, which the card draws first (keptAsked).
 */

/** `t` as the card that asks the question `r` it keeps, in the shape of a card in needs: that one's words, choices, time and id, an id given by likeness of words marked as the card marks its own. Its session is the one that asked, none where the record names none. Never stored. Pure. */
export function asQuestion(t: OrgThread, r: ThreadReply, choices = choicesAsked(t, { r })): OrgThread {
  const { askId: own, askIdByWords: mark, reply_sid: _later, reply_host: _host, ...card } = t;
  const as: OrgThread = {
    ...card, state: 'needs', ask: r.ask?.trim() || undefined, reply: r.text.trim() || undefined, replyAt: r.at, needsAt: r.at,
    options: choices.map((c, i) => ({ ...c, id: c.id ?? String(i + 1) })), ...(r.userKind ? { userKind: r.userKind } : {}), ...(r.sid ? { reply_sid: r.sid, ...(r.host ? { reply_host: r.host } : {}) } : {}),
  };
  if (!r.askId) return as;
  return r.askIdAlike ? withAskId(as, r.askId, 'words') : { ...as, askId: r.askId, ...(mark && r.askId === own ? { askIdByWords: mark } : {}) };
}

/** `t` as it asks him the decision that waits on it: itself in needs, else as the question it keeps. Undefined: it asks nothing. Pure. */
export function askingCard(t: OrgThread): OrgThread | undefined {
  if (t.closed) return undefined;
  if (t.state === 'needs') return t;
  const kept = keptAsked(t);
  return kept && asQuestion(t, kept.r, choicesAsked(t, kept));
}

/** When the question that waits on `t` was put before him, or was last where none waits: the time of askingCard alone, for a pass over every card of a node. Pure. */
export const askedAt = (t: OrgThread): string | undefined => keptAsked(t)?.r.at ?? t.needsAt;

export interface WaitingDecision {
  /** The question in one line: its own line, else its words' first sentence. Null: it was put with neither (its title names it). */
  ask: string | null;
  /** The words it was put with. */
  words?: string;
  options: NonNullable<OrgThread['options']>;
  /** Its decision id; none when likeness of words gave it (ask-id-words.ts shownAskId). */
  id?: string;
  /** When it was put before him. */
  at?: string;
  /** The session that put it, when known. */
  sid?: string;
  /** The card's own `reply` says something newer than this question. */
  kept: boolean;
}

/** The decision that waits on him on `t`. Pure. */
export function waitingDecision(t: object): WaitingDecision | undefined {
  const as = askingCard(t as OrgThread), id = as && shownAskId(as), says = as && cardSays(as);
  return as && {
    ask: threadAskText(as), ...(says ? { words: says.text } : {}), options: as.options ?? [], ...(id ? { id } : {}), ...(as.needsAt ? { at: as.needsAt } : {}), ...(as.reply_sid ? { sid: as.reply_sid } : {}), kept: as !== t,
  };
}

/** The question that waits on `t`, for a text that also gives the card's stored `reply`: of one it keeps, its words, which that reply does not say; else the line the card holds, if any. Undefined: none waits, or the reply is the question. Pure. */
export function askBesideReply(t: Pick<OrgThread, 'state' | 'ask'>): string | undefined {
  const d = waitingDecision(t);
  return (d?.kept ? d.ask : d && t.ask) || undefined;
}
