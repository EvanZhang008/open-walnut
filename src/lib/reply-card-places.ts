/**
 * Where a saved reply's cards stand in the text a chat row sends: the `cards` of an assistant row on
 * `GET /api/v1/sessions/:id/transcript`. A row's `text` has no card lines any more, so a client that
 * reads only the row cannot tell whose words are whose; here the server, which holds the reply as
 * written, says it. The one function every builder of those rows calls (core/session-projection.ts
 * for the primary, core/sessions/transcript-from-jsonl.ts for a host's stream file).
 *
 * What a card is comes from card-chat-pieces.ts (chatCardPieces, foldCardPieces), the web chat's own
 * split, each line read as the server filed it (CARD_FILED_READ). This file only finds those words in `text`: line by line,
 * in order, since hiding takes whole lines out and never moves one.
 *
 * Offsets are UTF-16 code units (a JavaScript string's own index, NSString's in Swift) into the very
 * `text` the row carries, after its trim and its clip. When a line of `text` is no line of the written
 * reply, nothing is said: a client then draws the reply plain, never a card with wrong words. Pure.
 */
import { chatCardPieces, foldCardPieces, replyMerges, writtenForCards, type LaterLines } from './card-chat-pieces.js';
import { CARD_FILED_READ } from './card-stream.js';

/** A run of the row's `text`: UTF-16 offsets, `to` past the last unit. */
export interface TextRun { from: number; to: number }
/** One card: its thread and its words. `also`: its later runs, where another card's words stand between. */
export interface ReplyCardPlace extends TextRun { thread: string; also?: TextRun[] }

/** What clipTranscriptText ends a cut text with. */
const CUT = '\u2026';

/** Whether line `raw` of the reply stands as `shown` in the text. The first line may have lost its start (a tag before it), the last its end (the clip). */
function standsAs(raw: string, shown: string, first: boolean, last: boolean): boolean {
  if (raw === shown) return true;
  if (first && raw.endsWith(shown)) return true;
  return last && shown.endsWith(CUT) && raw.startsWith(shown.slice(0, -CUT.length));
}

/**
 * The cards of `text`, a reply's words as its row sends them, from the reply as `written` (absent: the
 * two are the same, so it holds no card line). `row`: what its row says of lines later messages wrote (writtenForCards). Undefined when it has none.
 */
export function replyCardPlaces(asWritten: string | undefined, text: string, row: LaterLines = {}): ReplyCardPlace[] | undefined {
  if (!asWritten || !text) return undefined;
  const written = writtenForCards(asWritten, row);
  // Each line read as the server filed it: a line with a wrong part is its card's without that part, never words plain beside it.
  const pieces = chatCardPieces(written, false, CARD_FILED_READ);
  if (!pieces) return undefined;
  // Folded with each piece's number as its words, so a folded card says which pieces it is made of.
  const folded = foldCardPieces(pieces.map((p, i) => ({ ...p, text: `${i}` })), replyMerges(written)).pieces;
  const cardOf = new Map<number, number>();
  folded.forEach((p, c) => { if (p.kind === 'card') for (const i of p.text.split('\n\n')) cardOf.set(Number(i), c); });

  const lines = pieces.flatMap((p, i) => p.text.split('\n').map((l) => ({ line: l.trimEnd(), card: cardOf.get(i) }))).filter((l) => l.line);
  const shown: Array<TextRun & { line: string }> = [];
  let at = 0;
  for (const l of text.split('\n')) {
    const line = l.trimEnd();
    if (line) shown.push({ line, from: at, to: at + line.length });
    at += l.length + 1;
  }
  const runs = new Map<number, TextRun[]>();
  let next = 0;
  let open: number | undefined;
  for (const [n, s] of shown.entries()) {
    while (next < lines.length && !standsAs(lines[next]!.line, s.line, n === 0, n === shown.length - 1)) next++;
    if (next === lines.length) {
      // A clip that left only its mark on the last line: no words of anyone's.
      if (n === shown.length - 1 && s.line === CUT) break;
      return undefined;
    }
    const { card } = lines[next++]!;
    if (card !== undefined) {
      const of = runs.get(card) ?? [];
      if (open === card) of[of.length - 1]!.to = s.to; else of.push({ from: s.from, to: s.to });
      runs.set(card, of);
    }
    open = card;
  }
  const places = [...runs].map(([card, [first, ...also]]) => {
    const p = folded[card]!;
    return { thread: p.kind === 'card' ? p.thread : '', ...first!, ...(also.length ? { also } : {}) };
  });
  return places.length ? places : undefined;
}
