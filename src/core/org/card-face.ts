/**
 * What an answered card draws that the card read (card-full.ts) must see too (2026-12-03: 3 of the 4
 * false alarms of one day were one class: the model called something "not written on the card" that
 * the card shows, because the face it read did not hold it). Two kinds of words are added to the face,
 * both drawn by the web card (OrgThreads.tsx):
 *   - his own messages, which the card draws as rows while threads_reply_is_card is in force
 *     (thread-reply-entries.tsx: an entry's messages, a holding row, and the "You asked" line), so
 *     "your two sentences" can be placed;
 *   - the thread it hangs under, one line "Part of <title>" (ThreadParentLine.tsx), "Asks again about
 *     <title>" (a follow-up), and "Moved here from <title>" (each a title only a list of threads or the
 *     thread itself gives).
 * One builder for every door: card-full.ts answeredFace and readAnswered are the only callers, and each
 * door's read goes through them. Pure, except `relatedTitles`, which reads the node's threads once.
 * Guard: tests/core/org/card-face-guard.test.ts lists what the web card reads of a thread and fails
 * on a drawn field that is neither in the face nor named as one that cannot explain a referent.
 */
import { isInterim } from './thread-answer-facts.js';
import { cardMessages, type CardView } from './thread-view.js';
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
  const first = cardMessages(t)[0];
  const out = rows.map((m) => rowOf(m, ROW_CHARS_MAX)).filter(Boolean);
  // His first message, when no row holds it: the card draws it as a line of its own, cut shorter.
  if (first && !seen.has(first.id)) {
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

/**
 * The titles of the other threads the card names, read as the web card reads them: the parent from
 * the same function (thread-layers-view.ts, drawn by the two layer switches), the thread it asks
 * again about by its id. One read of the node's threads, only when the card names one. Never throws.
 */
export async function relatedTitles(taskId: string, t: OrgThread): Promise<RelatedTitles> {
  const out: RelatedTitles = {};
  const moved = movedFromWords(t);
  if (moved) out.movedFrom = moved;
  try {
    const layered = !!t.branchOf && (await (await import('./thread-layers-switch.js')).threadsLayersOn());
    if (!layered && !t.follows) return out;
    const { readThreads } = await import('./threads-store.js');
    const threads = (await readThreads(taskId)).threads;
    const all = threads.some((x) => x.id === t.id) ? threads.map((x) => (x.id === t.id ? t : x)) : [...threads, t];
    if (layered) {
      const [{ threadParents, branchesDrawn }, { layersAutoFlag }] = await Promise.all([import('./thread-layers-view.js'), import('./thread-layers-auto.js')]);
      const title = threadParents(branchesDrawn(all, await layersAutoFlag.on())).get(t.id)?.title;
      if (title) out.partOf = cut(flat(title), TITLE_MAX);
    }
    const again = t.follows ? flat(all.find((x) => x.id === t.follows)?.title) : '';
    if (again) out.asksAgainAbout = cut(again, TITLE_MAX);
  } catch { /* the card is read without them */ }
  return out;
}
