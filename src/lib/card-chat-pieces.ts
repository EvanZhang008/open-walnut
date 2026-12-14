/**
 * A reply as the chat draws it with thread cards in the chat (experiment threads_chat_cards; 2026-12-11,
 * the user, paraphrased: everything the same as the conversation, only the part of a reply that is a
 * thread's answer drawn as that thread's card): its words outside every thread's part in place, and
 * each thread's part as one card piece, the card tags themselves never drawn.
 *
 * What a part is comes from the store's own readers, never a second parser, so the chat and the
 * stored card agree on whose words are whose: cardSpans says which lines a tag holds; a reply that
 * opens a thread (`<walnut-card open="th-..."/>`) is read by pairs (card-pairs.ts cardPairs `owners`:
 * whose each line is); one with no opening line gives each end line the words above it back to the tag
 * before (card-tag.ts partRanges, the rule partsOf reads).
 *
 * The chat draws what was written: a part is a card when its own end line reads as a card line read
 * ALONE (readCardTags of that one tag, as the live card reads: CARD_STREAM_READ) and the part has words.
 * The whole reply's read decides nothing here (2026-12-11, a real reply of 6 parts and 2 more lines drew
 * no card at all): its brakes on writes (CARD_MAX lines, one line per thread) are no drawing rules, so a
 * reply of nine parts draws nine pieces. The chat then draws ONE card per thread a reply's parts stand on
 * now (foldCardPieces; the lead, 2026-12-14: every extra card is one more "seen" mark for him). An opened
 * part may end with
 * its own thread's merge line (the usual answer to a message that belongs to an open thread): it is a
 * card, as it was while written; so are the words above a merge line with no opening (2026-12-12: replies
 * that joined a follow-up to its thread with a merge line alone, or with the target's state line after it,
 * drew no card, though the store files those words as that thread's answer). A line that only merges a
 * thread or moves its state with no words of its own is no card (the chat keeps its thread line under the reply);
 * words are what the screen shows (shownWords: a tasks line or a turn marker above a merge line is none, as
 * the store reads it: core/org/reply-part.ts replyPartText. 2026-12-14, QA: a lead's reply put its tasks
 * line above a second merge line into the same thread and drew a second, empty card with its own
 * Acknowledge and Reply). While the words are still
 * written a card is there from its opening line on (`closed` false): the frame is there before the
 * first word, and its end line arriving changes nothing above the words, whatever that line reads as:
 * an opened part whose end line the reader refuses alone (an attribute it does not know) stays its
 * thread's card, with no line of its own (2026-12-11, the user, paraphrased: a card turned into plain
 * text all of a sudden). With no opening a refused line names no part, so its words stay words, as
 * they were while written. Pure, shared with the web client.
 */
import { CARD_TAG_NAME, cardSpans, partRanges, readCardTags, type CardSpan, type CardTag } from './card-tag.js';
import { cardPairs, emptyCarry, openingOf } from './card-pairs.js';
import { openingsAlone } from './card-open-inline.js';
import { CARD_STREAM_READ } from './card-stream.js';
import { stripTurnMarker } from './turn-end-marker.js';

/** One drawn piece of a reply: words as the chat draws them, or one thread's part in its card. */
export type ChatPiece =
  | { kind: 'words'; text: string }
  | {
    kind: 'card'; thread: string; text: string;
    /** Its end line came (false: an opening whose words are still written, or end in a later message). */
    closed: boolean;
    /** The end line as read alone, when it came and reads (a refused one closes the card with no tag). */
    tag?: CardTag;
  };

const HEAD = `<${CARD_TAG_NAME}`;
const bare = (l: string) => l.replace(/\r$/u, '');
/** Blank lines off both ends; the first line's own indent stays (an indented code block). */
const blankTrimmed = (lines: readonly string[]): string => {
  let s = 0, e = lines.length;
  while (s < e && !lines[s].trim()) s++;
  while (e > s && !lines[e - 1].trim()) e--;
  return lines.slice(s, e).join('\n').replace(/\s+$/u, '');
};

/** A part's words as the screen shows them (Walnut's own lines, the tasks line and the turn marker never print), the store's rule. */
const shownWords = (text: string): string => stripTurnMarker(text).trim();

/** One part drawn as a card: its thread, whether its end line came, and that line as read alone when it reads. */
interface CardPart { thread: string; ended: boolean; tag?: CardTag }

/**
 * The reply cut into what the chat draws, in order; null when it holds no thread's part (draw it as
 * today). `streaming`: the reply is still being written: a tag that started and has not closed is
 * cut off with what follows (as stripCardTags does), and an opening's words with no end line yet
 * are its card's. Pure.
 */
export function chatCardPieces(raw: string, streaming = false): ChatPiece[] | null {
  if (!raw.includes(HEAD)) return null;
  // An opening written inline goes on a line of its own first, as the reader reads it.
  let lines = openingsAlone(raw).text.split('\n');
  let spans = cardSpans(lines);
  const open = streaming ? spans.find((s) => s.open) : undefined;
  if (open) { lines = lines.slice(0, open.start); spans = cardSpans(lines); }
  if (!spans.length) return null;
  const tagOf = (s: CardSpan) => lines.slice(s.start, s.end + 1).map(bare).join('\n');
  const opening = spans.map((s) => (s.closed ? openingOf(tagOf(s)) : null));
  // Each end line read alone: the card it gives, and the thread it names even when refused.
  const alone = spans.map((s, n) => (s.closed && opening[n] === null ? readCardTags(tagOf(s), CARD_STREAM_READ) : null));
  const lineOf = (n: number): CardTag | undefined => {
    const c = alone[n]?.cards[0];
    if (!c) return undefined;
    const { part: _none, ...line } = c;
    return line;
  };
  const namedBy = (n: number) => alone[n]?.cards[0]?.thread ?? alone[n]?.unread[0]?.thread;
  // Whose each line is: a key of `parts` (a card), '' (words) or null (a tag's line).
  const owner = new Array<string | null>(lines.length).fill('');
  for (const s of spans) owner.fill(null, s.start, s.end + 1);
  const parts = new Map<string, CardPart>();
  // An opening's frame: the key of the part its words make.
  const frameOf = new Map<number, string>();
  const gapAfter = (n: number) => ({ from: spans[n].end + 1, to: spans[n + 1]?.start ?? lines.length });
  const pairs = opening.some((o) => o !== null) ? cardPairs(lines, spans, opening, tagOf, emptyCarry(), !streaming) : null;
  if (pairs) {
    // A thread whose words are still open at the end: a card from its opening on (its line may come later).
    const writing = new Set(pairs.carry.segs.filter((x) => !x.taken).map((x) => x.thread));
    const used = new Set<number>();
    /** The first end line after span `n` naming `thread` that no part took yet (`pool` says which lines may). */
    const takerOf = (thread: string, n: number, pool: (m: number) => boolean) => {
      for (let m = n + 1; m < spans.length; m++) if (alone[m] && !used.has(m) && pool(m) && namedBy(m) === thread) return m;
      return -1;
    };
    // The pairs' own words (owners say they are the thread's): the end line cardPairs gave them to takes them.
    // A thread opened again in this reply, whose words cardPairs reads as no card's: the next unused line naming it.
    const firsts: number[] = [];
    const agains: number[] = [];
    const seen = new Set<string>();
    opening.forEach((o, n) => {
      if (!o || !('thread' in o)) return;
      (seen.has(o.thread) ? agains : firsts).push(n);
      seen.add(o.thread);
    });
    const place = (n: number, pool: (m: number) => boolean, again: boolean) => {
      const thread = (opening[n] as { thread: string }).thread;
      const { from, to } = gapAfter(n);
      // The words cardPairs gave the thread (or, opened again, gave no one); none: they are words.
      if (from < to && pairs.owners[from] !== (again ? null : thread)) return;
      const m = takerOf(thread, n, pool);
      let part: CardPart | undefined;
      if (m >= 0) {
        used.add(m);
        const tag = lineOf(m);
        // A refused line still ends the part: the card it was while written stays, with no line of its own.
        part = { thread, ended: true, ...(tag ? { tag } : {}) };
      } else if (!again && writing.has(thread)) part = { thread, ended: false };
      if (!part) return;
      const key = `${n}`;
      parts.set(key, part);
      frameOf.set(n, key);
      owner.fill(key, from, to);
    };
    for (const n of firsts) place(n, (m) => !pairs.dropped.has(m), false);
    for (const n of agains) place(n, () => true, true);
  } else {
    const ranges = partRanges(lines, spans);
    spans.forEach((_s, n) => {
      const c = lineOf(n);
      const r = ranges[n];
      // No opening: a line with words of its own is its thread's card, a merge line too (the store files
      // those words once, as the answer on the thread it merges into); a line with none draws nothing.
      if (!c || !r.own) return;
      const key = `${n}`;
      parts.set(key, { thread: c.thread, ended: true, tag: c });
      owner.fill(key, r.from, r.to);
    });
  }
  const out: Array<{ owner: string; lines: string[] }> = [];
  const startsAt = new Map(spans.map((s, n) => [s.start, n] as const));
  for (let i = 0; i < lines.length; i++) {
    const n = startsAt.get(i);
    if (n !== undefined) {
      // An opening begins its card's frame here, before any of its words.
      const key = frameOf.get(n);
      if (key !== undefined && out[out.length - 1]?.owner !== key) out.push({ owner: key, lines: [] });
      i = spans[n].end;
      continue;
    }
    const who = owner[i] ?? '';
    const last = out[out.length - 1];
    if (last && last.owner === who) last.lines.push(bare(lines[i]));
    else out.push({ owner: who, lines: [bare(lines[i])] });
  }
  const pieces: ChatPiece[] = [];
  let drawnCard = false;
  for (const p of out) {
    const text = blankTrimmed(p.lines);
    const part = p.owner ? parts.get(p.owner) : undefined;
    if (!part) {
      if (!text) continue;
      const prev = pieces[pieces.length - 1];
      // Words on both sides of a line that drew nothing (a merge line, a state move) stay one run.
      if (prev?.kind === 'words') prev.text += `\n\n${text}`;
      else pieces.push({ kind: 'words', text });
      continue;
    }
    const closed = part.ended;
    // An ended part with no words the screen shows draws nothing (its merge or state note stays on the thread).
    if (closed && !shownWords(text)) continue;
    drawnCard = true;
    pieces.push({ kind: 'card', thread: part.thread, text, closed, ...(part.tag ? { tag: part.tag } : {}) });
  }
  return drawnCard ? pieces : null;
}

type CardPiece = Extract<ChatPiece, { kind: 'card' }>;

/**
 * One card per thread a reply's parts stand on now (the lead, 2026-12-14: in one reply one thread draws ONE card;
 * QA saw a merge into X beside X's answer draw a second card of X). `standsOn`: the thread a part stands on now
 * (the web's threadNow: followed through a merge or a move, by the threads as stored, so a merge the store refused
 * folds nothing). A later part on the same thread joins the first one's card, its words after the ones there; the
 * card is closed once every part of it is; it keeps the first part's thread and line. Words pieces stay where they
 * are. Pure, shared with the web client.
 */
export function foldCardPieces(pieces: readonly ChatPiece[], standsOn: (p: CardPiece) => string): ChatPiece[] {
  const out: ChatPiece[] = [];
  const cardOn = new Map<string, CardPiece>();
  for (const p of pieces) {
    if (p.kind !== 'card') { out.push(p); continue; }
    const on = standsOn(p);
    const same = cardOn.get(on);
    if (!same) {
      const card = { ...p };
      cardOn.set(on, card);
      out.push(card);
      continue;
    }
    same.text = [same.text, p.text].filter(Boolean).join('\n\n');
    same.closed = same.closed && p.closed;
    if (!same.tag && p.tag) same.tag = p.tag;
  }
  // Words on both sides of a card that joined an earlier one stay one run.
  return out.reduce<ChatPiece[]>((acc, p) => {
    const prev = acc[acc.length - 1];
    if (p.kind === 'words' && prev?.kind === 'words') acc[acc.length - 1] = { kind: 'words', text: `${prev.text}\n\n${p.text}` };
    else acc.push(p);
    return acc;
  }, []);
}
