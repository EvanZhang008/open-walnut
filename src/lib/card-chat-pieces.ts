/**
 * A reply as the chat draws it with thread cards in the chat (experiment threads_chat_cards; 2026-12-11,
 * the user, paraphrased: everything the same as the conversation, only the part of a reply that is a
 * thread's answer drawn as that thread's card): its words outside every thread's part in place, and
 * each thread's part as one card piece, the card tags themselves never drawn.
 *
 * What a part is comes from the store's own readers, never a second parser, so the chat and the
 * stored card never disagree: cardSpans says which lines a tag holds; a reply that opens a thread
 * (`<walnut-card open="th-..."/>`) is read by pairs (card-pairs.ts cardPairs `owners`: whose each line
 * is); one with no opening line gives each end line the words above it back to the tag before
 * (card-tag.ts partRanges, the rule partsOf reads). A thread is drawn as a card only where the store
 * reads its line (readCardTags, as the live card reads it: CARD_STREAM_READ) and the part has words,
 * or, while the words are still written, from its opening line on (`closed` false): so the frame is
 * there before the first word, and its end line arriving changes nothing above the words. A line that
 * only merges a thread or moves its state with no words of its own is no card (the chat keeps its
 * thread line under the reply). Pure, shared with the web client.
 */
import { CARD_TAG_NAME, cardSpans, partRanges, readCardTags, type CardSpan, type CardTag } from './card-tag.js';
import { cardPairs, emptyCarry, openingOf } from './card-pairs.js';
import { openingsAlone } from './card-open-inline.js';
import { CARD_STREAM_READ } from './card-stream.js';

/** One drawn piece of a reply: words as the chat draws them, or one thread's part in its card. */
export type ChatPiece =
  | { kind: 'words'; text: string }
  | {
    kind: 'card'; thread: string; text: string;
    /** Its end line came (false: an opening whose words are still written, or end in a later message). */
    closed: boolean;
    /** The end line as read, when it came. */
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
  const whole = lines.join('\n');
  // The lines the store reads, one per thread, with their parts: a card only for one of these.
  const read = readCardTags(whole, CARD_STREAM_READ);
  const stored = new Map(read.cards.filter((c) => !c.merge && c.part?.trim()).map((c) => [c.thread, c] as const));
  const owner = new Array<string | null>(lines.length).fill('');
  for (const s of spans) owner.fill(null, s.start, s.end + 1);
  const pairs = opening.some((o) => o !== null) ? cardPairs(lines, spans, opening, tagOf, emptyCarry(), !streaming) : null;
  // A thread whose words are still open at the end: a card from its opening on (its line may come later).
  const writing = new Set(pairs?.carry.segs.filter((x) => !x.taken).map((x) => x.thread) ?? []);
  if (pairs) {
    pairs.owners.forEach((o, i) => { if (owner[i] !== null) owner[i] = o && (stored.has(o) || writing.has(o)) ? o : ''; });
  } else {
    const ranges = partRanges(lines, spans);
    spans.forEach((s, n) => {
      const c = s.closed ? readCardTags(tagOf(s), CARD_STREAM_READ).cards[0] : undefined;
      const r = ranges[n];
      if (c && r.own && stored.get(c.thread)) owner.fill(c.thread, r.from, r.to);
    });
  }
  const out: Array<{ owner: string; lines: string[] }> = [];
  const startsAt = new Map(spans.map((s, n) => [s.start, n] as const));
  let drawnCard = false;
  for (let i = 0; i < lines.length; i++) {
    const n = startsAt.get(i);
    if (n !== undefined) {
      const o = opening[n];
      // An opening begins its card's frame here, before any of its words.
      if (o && 'thread' in o && (stored.has(o.thread) || writing.has(o.thread))) {
        const last = out[out.length - 1];
        if (!last || last.owner !== o.thread) out.push({ owner: o.thread, lines: [] });
      }
      i = spans[n].end;
      continue;
    }
    const who = owner[i] ?? '';
    const last = out[out.length - 1];
    if (last && last.owner === who) last.lines.push(bare(lines[i]));
    else out.push({ owner: who, lines: [bare(lines[i])] });
  }
  const pieces: ChatPiece[] = [];
  for (const p of out) {
    const text = blankTrimmed(p.lines);
    if (!p.owner) {
      if (!text) continue;
      const prev = pieces[pieces.length - 1];
      // Words on both sides of a line that drew nothing (a merge line, a state move) stay one run.
      if (prev?.kind === 'words') prev.text += `\n\n${text}`;
      else pieces.push({ kind: 'words', text });
      continue;
    }
    const tag = stored.get(p.owner);
    const closed = !writing.has(p.owner) && !!tag;
    if (!text && closed) continue;
    drawnCard = true;
    pieces.push({ kind: 'card', thread: p.owner, text, closed, ...(tag ? { tag } : {}) });
  }
  return drawnCard ? pieces : null;
}
