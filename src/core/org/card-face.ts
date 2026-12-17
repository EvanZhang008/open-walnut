/**
 * What an answered card draws that the card read (card-full.ts) must see too (2026-12-03: 3 of the 4
 * false alarms of one day were one class: the model called something "not written on the card" that
 * the card shows, because the face it read did not hold it). Two kinds of words are added to the face,
 * both drawn by the web card (OrgThreads.tsx):
 *   - his own messages, which the card draws as rows while threads_reply_is_card is in force
 *     (thread-reply-entries.tsx: an entry's messages, a holding row, and the "You asked" line), so
 *     "your two sentences" can be placed;
 *   - the thread it hangs under, one line "Parent: <title>" (ThreadParentLine.tsx), "Asks again about
 *     <title>" (a follow-up), and "Moved here from <title>" (each a title only a list of threads or the
 *     thread itself gives).
 * One builder for every door: the answered card's face (card-full.ts answeredFace, which every door's read
 * goes through) and the face of a card that asks him (askFaceIn, askFaceFor: the store's doors and the thread
 * check) take these parts from the code here, never a copy (the thread check's own read, thread-audit-whole.ts, judges by the plain rules and keeps the plain face). Pure, except the async readers, which read the
 * node's threads once and only when the card names another thread.
 * Guard: tests/core/org/card-face-guard.test.ts lists what the web card reads of a thread and fails
 * on a drawn field that is neither in the face nor named as one that cannot explain a referent.
 */
import { isInterim } from './thread-answer-facts.js';
import { threadFace, type CardFace } from './card-whole.js';
import { cardFullNow } from './card-full-switch.js';
import { threadsLayersNow } from './thread-layers-switch.js';
import { branchesDrawn, threadParents } from './thread-layers-view.js';
import { replyIsCardNow } from './reply-is-card-switch.js';
import { cardMessages, cardView, type CardView } from './thread-view.js';
import type { OrgThread, ThreadMessage } from './threads-model.js';

/** Rows of his the face keeps (the newest; a card with more is long, and the model reads the end of it). */
export const ROWS_MAX = 5;
/** How much of one message the face keeps, by code point (the card's "You asked" line cuts at 240). */
export const ROW_CHARS_MAX = 400;
/** The "You asked" line's own cut (web thread-reply-card-model.ts ASKED_MAX). */
const ASKED_CHARS_MAX = 240;
/** A title read from another thread is cut here. */
const TITLE_MAX = 160;

const flat = (s: string | undefined): string => (s ?? '').replace(/\s+/g, ' ').trim();
function cut(s: string, max: number): string {
  const points = Array.from(s);
  return points.length <= max ? s : `${points.slice(0, max).join('').trimEnd()}\u2026`;
}

/** One message of his as the card's row says it: its words, with the letter it answers when it is an answer to one. */
function rowOf(m: ThreadMessage, max: number): string {
  const words = flat(m.text) || (m.images?.length ? 'A picture' : '');
  if (!words) return '';
  const letter = m.via === 'letter' ? `(answering \u201c${cut(flat(m.about) || 'a letter', TITLE_MAX)}\u201d) ` : '';
  return `${letter}${cut(words, max)}`;
}

/**
 * His messages the web card draws as rows (the experiment's entries: OrgThreads.tsx `entries` and
 * `holding`, then the "You asked" line for his first message when no row holds it), oldest first,
 * the newest ROWS_MAX of the rows, each cut to ROW_CHARS_MAX. The card draws something else in their place
 * when it waits in a task or he acknowledged it while its work runs; the read is of answered cards, which are neither. Pure.
 */
export function hisRowsOnCard(t: OrgThread, card: CardView<ThreadMessage>): string[] {
  const drawn = [
    ...(card.entries ?? []).filter((e) => e.kind === 'exchange').flatMap((e) => e.exchange?.messages ?? []),
    ...card.waiting.filter(isInterim).flatMap((x) => x.messages),
  ];
  const seen = new Set<string>();
  const rows = drawn.filter((m) => !seen.has(m.id) && !!seen.add(m.id)).sort((a, b) => a.at.localeCompare(b.at)).slice(-ROWS_MAX);
  const out = rows.map((m) => rowOf(m, ROW_CHARS_MAX)).filter(Boolean);
  // His first message, when no row kept by the cap holds it (he read its answer, or the cap cut its row): the card
  // draws it as a line of its own, cut shorter.
  const first = cardMessages(t)[0];
  if (first && !rows.some((m) => m.id === first.id)) {
    const line = rowOf(first, ASKED_CHARS_MAX);
    if (line) out.unshift(line);
  }
  return out;
}

/** The titles the card's lines name: the thread it hangs under, the one it asks again about, where it moved from. */
export interface RelatedTitles {
  partOf?: string;
  asksAgainAbout?: string;
  movedFrom?: string;
}

/** `Moved here from <title>: <why>`, as the card's line says it. Pure. */
export function movedFromWords(t: Pick<OrgThread, 'movedFrom' | 'closed'>): string | undefined {
  if (t.closed || !t.movedFrom) return undefined;
  const title = flat(t.movedFrom.title);
  if (!title) return undefined;
  const why = flat(t.movedFrom.why);
  return cut(why ? `${title}: ${why}` : title, TITLE_MAX * 2);
}

/** The two layer switches as last read (a store lock may not await): `relatedTitles` and `faceFlags` keep the second here. */
let autoRead = false;

/**
 * The titles the card's lines name, from the node's threads `all` (which may lack `t`): the parent from the
 * function the web card draws it by (thread-layers-view.ts, under the two layer switches), the thread it asks
 * again about by its id, and where it moved from. Pure.
 */
export function relatedOf(all: readonly OrgThread[], t: OrgThread, layered: boolean, auto: boolean): RelatedTitles {
  const out: RelatedTitles = {};
  const moved = movedFromWords(t);
  if (moved) out.movedFrom = moved;
  const list = all.some((x) => x.id === t.id) ? all.map((x) => (x.id === t.id ? t : x)) : [...all, t];
  if (layered && t.branchOf) {
    const title = threadParents(branchesDrawn(list, auto)).get(t.id)?.title;
    if (title) out.partOf = cut(flat(title), TITLE_MAX);
  }
  const again = t.follows ? flat(list.find((x) => x.id === t.follows)?.title) : '';
  if (again) out.asksAgainAbout = cut(again, TITLE_MAX);
  return out;
}

/** The switches a face is built by. */
export interface FaceFlags { full: boolean; layered: boolean; auto: boolean }

/** The switches read from the config now. */
export async function faceFlags(): Promise<FaceFlags> {
  const { cardFullOn } = await import('./card-full-switch.js');
  const full = await cardFullOn();
  const [{ threadsLayersOn }, { layersAutoFlag }] = await Promise.all([import('./thread-layers-switch.js'), import('./thread-layers-auto.js')]);
  const [layered, auto] = await Promise.all([threadsLayersOn(), layersAutoFlag.on()]);
  autoRead = auto;
  return { full, layered, auto };
}

/** The switches as last read, for a store lock. */
export function faceFlagsNow(): FaceFlags {
  return { full: cardFullNow(), layered: threadsLayersNow(), auto: autoRead };
}

/** `relatedOf` with the node's threads read once, and only when the card names a parent or a thread it asks again about. Never throws. */
export async function relatedTitles(taskId: string, t: OrgThread): Promise<RelatedTitles> {
  try {
    const { layered, auto } = await faceFlags();
    const needsList = (layered && !!t.branchOf) || !!t.follows;
    const all = needsList ? (await (await import('./threads-store.js')).readThreads(taskId)).threads : [];
    return relatedOf(all, t, layered, auto);
  } catch { return movedFromWords(t) ? { movedFrom: movedFromWords(t)! } : {}; /* the card is read without them */ }
}

/**
 * The card that asks him (card-whole.ts threadFace) as he reads it, with the parts the card draws beside its
 * words: the same ones, from the same code, as the answered card's face (his rows while the experiment draws
 * them, the parent's title, "Asks again about", "Moved here from"). Only while threads_card_full is on; off, the face is as before. Pure.
 */
export function askFaceIn(all: readonly OrgThread[], t: OrgThread, flags: FaceFlags): CardFace {
  if (!flags.full) return threadFace(t);
  // A card that shows a task's own ask draws none of his rows (OrgThreads.tsx: `held`).
  const card = replyIsCardNow() && !t.reportAsk ? cardView(t, undefined, { reply: true }) : null;
  const rows = card ? hisRowsOnCard(t, card) : [];
  const posts = card ? postsOnCard(t, card) : [];
  return threadFace(t, { ...relatedOf(all, t, flags.layered, flags.auto), ...(rows.length ? { hisRows: rows } : {}), ...(posts.length ? { posts } : {}) });
}

/**
 * The node's own words a card that asks him draws whole beside its summary (2026-12-17: a text he approves,
 * too long for the summary's 2,000 characters, stood whole in the thread's first post and was refused for
 * not being on the card): its first post while he has not read it, as the web card draws it (OrgThreads.tsx
 * cardDrawn: an `opener` entry of cardEntriesOf, while threads_reply_is_card is in force), whole, unless it
 * is the summary itself. Its gates are the web's, read the safe way: none on a card asked in a task or held
 * from one, where cardDrawn draws no entry; the third, a card he acknowledged at work (knownHere), is a
 * pending card, which no door reads (it reads a card waiting on him). Only the first post: an answer
 * entry may be one reply shared with another thread, which the card leaves out by a set this read does not
 * have (thread-view.ts sharedAnswers), so it is never counted as on the card. A stored thread has none of
 * the view's gates (thread-task-ask.ts and thread-report-ask.ts add them to a list's rows; a card asked in
 * a task is pending, and one holding a task's ask carries `reportAsk`, which askFaceIn reads). Pure.
 */
export function postsOnCard(t: OrgThread & ViewGates, card: CardView<ThreadMessage>): string[] {
  if (t.askedIn || t.heldAsk) return [];
  const summary = flat(threadFace(t).summary);
  return (card.entries ?? []).filter((e) => e.kind === 'opener')
    .map((e) => e.text.trim()).filter((text) => text && flat(text) !== summary);
}

/** The gates the web card reads that only a view of the thread carries (OrgThreads.tsx `asked`, `held`). */
type ViewGates = { askedIn?: unknown; heldAsk?: unknown };

/** The same, the node's threads read here. Never throws. */
export async function askFaceFor(taskId: string, t: OrgThread): Promise<CardFace> {
  try {
    const flags = await faceFlags();
    const needsList = flags.full && ((flags.layered && !!t.branchOf) || !!t.follows);
    return askFaceIn(needsList ? (await (await import('./threads-store.js')).readThreads(taskId)).threads : [], t, flags);
  } catch { return threadFace(t); }
}
