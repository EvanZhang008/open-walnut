/**
 * A reply as the chat draws it with thread cards in the chat (experiment threads_chat_cards).
 * Only a thread's answer changes form, the rest of the conversation is drawn as without cards: the reply's
 * words outside every thread's part in place, and each thread's part as one card piece, the card tags
 * themselves never drawn.
 *
 * What a part is comes from the store's own readers, never a second parser, so the chat and the
 * stored card agree on whose words are whose: cardSpans says which lines a tag holds; a reply that
 * opens a thread (`<walnut-card open="th-..."/>`) is read by pairs (card-pairs.ts cardPairs `owners`:
 * whose each line is); one with no opening line gives each end line the words above it back to the tag
 * before (card-tag.ts partRanges, the rule partsOf reads).
 *
 * The chat draws what was written: a part is a card when its own end line reads as a card line read
 * ALONE (readCardTags of that one tag, as the live card reads: CARD_STREAM_READ) and the part has words.
 * The whole reply's read decides nothing here (a reply of many parts and a few more lines would draw
 * no card at all): its brakes on writes (CARD_MAX lines, lines that cannot stand together) are no drawing rules, so a
 * reply of nine parts draws nine pieces. The chat then draws ONE card per thread a reply's parts name, by
 * the reply's own merge lines (foldCardPieces: every extra card is one more "seen" mark to clear). An opened
 * part may end with
 * its own thread's merge line (the usual answer to a message that belongs to an open thread): it is a
 * card, as it was while written; so are the words above a merge line with no opening (a reply may
 * join a follow-up to its thread with a merge line alone, or with the target's state line after it,
 * and the store files those words as that thread's answer, so they need a card). A line that only merges a
 * thread or moves its state with no words of its own is no card (the chat keeps its thread line under the reply);
 * words are what the screen shows (shownWords: a tasks line or a turn marker above a merge line is none, as
 * the store reads it: core/org/reply-part.ts replyPartText. 2026-12-14, QA: a lead's reply put its tasks
 * line above a second merge line into the same thread and drew a second, empty card with its own
 * Acknowledge and Reply). While the words are still
 * written a card is there from its opening line on (`closed` false): the frame is there before the
 * first word, and its end line arriving changes nothing above the words, whatever that line reads as:
 * an opened part whose end line the reader refuses alone (an attribute it does not know) stays its
 * thread's card, with no line of its own (bug of 2026-12-11: a card already drawn was replaced by plain
 * text). With no opening a refused line names no part, so its words stay words, as
 * they were while written. A reply that says more on a thread after its line is read block by block, as the turn's
 * end reads it (card-turn-blocks.ts). Pure, shared with the web client.
 */
import { CARD_TAG_NAME, cardSpans, cardsLeftOpen, partRanges, readCardTags, type CardReadOptions, type CardSpan, type CardTag } from './card-tag.js';
import { closesNow, endsOnWords, namesRequest, onlyTells, takesTurnWords } from './card-turn.js';
import { blockStarts, messageBlocks } from './card-turn-blocks.js';
import { cardPairs, emptyCarry, openingOf, tagText, withoutEmptyOpenings } from './card-pairs.js';
import { openingsAlone } from './card-open-inline.js';
import { isReceipt, plainStateLine, sharedRuns } from './card-merge-line.js';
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
    /** The other threads whose parts this card holds (foldCardPieces): their lines under the reply are not drawn again. */
    joined?: string[];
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

/**
 * The reply's lines as the chat reads them: an opening written inline on a line of its own first (as the reader
 * reads it), and while it streams a tag that started and has not closed cut off with what follows.
 */
function replyLines(raw: string, streaming: boolean): { lines: string[]; spans: CardSpan[] } {
  let lines = openingsAlone(raw).text.split('\n');
  let spans = withoutEmptyOpenings(lines, cardSpans(lines));
  const open = streaming ? spans.find((s) => s.open) : undefined;
  if (open) { lines = lines.slice(0, open.start); spans = withoutEmptyOpenings(lines, cardSpans(lines)); }
  return { lines, spans };
}

/** What a history row says of the card lines later messages of its turn wrote alone (history-parse.ts). */
export interface LaterLines { laterLinesAt?: number | undefined; laterOpened?: readonly string[] | undefined }

/**
 * The reply as written, for its cards. A card line written later in the turn, in a message of its own, rides the reply before it
 * (`row`, history-parse.ts: laterLinesAt, where those lines begin), so it reads as if it stood right below those words. As at the turn's
 * end (core/org/reply-card-earlier.ts) it takes them only where the reply ends in words of no card and the line ends its matter: one at
 * work, aside, owed, with an emoji or closing on his words leaves them the chat's. A line that takes none is left out here, never one that
 * ends words its card was opened for, in this reply or an earlier one of the turn (laterOpened), nor a merge line. Pure.
 */
export function writtenForCards(written: string, row: LaterLines): string {
  const from = row.laterLinesAt;
  if (from === undefined || from >= written.length) return written;
  const own = written.slice(0, from), lines = own.split('\n'), later = written.slice(from).split('\n'), here = cardsLeftOpen([own]);
  // A turn that opens a card says by its openings whose its words are: the others are the chat's.
  const open = new Set([...(row.laterOpened ?? []), ...(here ?? [])]), loose = !row.laterOpened && !here && !!shownWords(lines.slice((cardSpans(lines).at(-1)?.end ?? -1) + 1).join('\n'));
  const none = cardSpans(later).filter((s) => {
    const c = s.closed ? readCardTags(tagText(later, s), CARD_STREAM_READ).cards[0] : undefined;
    return !!c && !c.merge && !open.has(c.thread) && (!loose || !endsOnWords(c) || closesNow(c) || !!c.emoji);
  });
  return none.length ? own + later.filter((_l, i) => !none.some((s) => i >= s.start && i <= s.end)).join('\n') : written;
}

/** One part drawn as a card: its thread, whether its end line came, and that line as read alone when it reads. */
interface CardPart { thread: string; ended: boolean; tag?: CardTag }

/**
 * The reply cut into what the chat draws, in order; null when it holds no thread's part (draw it as
 * today). `streaming`: the reply is still being written: a tag that started and has not closed is
 * cut off with what follows (as stripCardTags does), and an opening's words with no end line yet
 * are its card's. Pure.
 */
export function chatCardPieces(raw: string, streaming = false, read: Readonly<CardReadOptions> = CARD_STREAM_READ): ChatPiece[] | null {
  if (!raw.includes(HEAD)) return null;
  const { lines, spans } = replyLines(raw, streaming);
  if (!spans.length) return null;
  const tagOf = (s: CardSpan) => tagText(lines, s);
  const opening = spans.map((s) => (s.closed ? openingOf(tagOf(s)) : null));
  // Each end line read alone: the card it gives, and the thread it names even when refused.
  const alone = spans.map((s, n) => (s.closed && opening[n] === null ? readCardTags(tagOf(s), read) : null));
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
  // Lines with no opening whose words above are their part, as stored, though the reply opens cards: one that starts a block of
  // its own (card-turn-blocks.ts), and those of a first block that opens none.
  const blocks = blockStarts(lines, spans), starts = new Map(blocks.map((b) => [b.span, b.from] as const));
  const first = opening.slice(0, blocks[0]?.span ?? 0);
  if (!first.some((o) => o !== null)) first.forEach((_o, n) => starts.set(n, n ? spans[n - 1]!.end + 1 : 0));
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
    // A line right under its own opening took the words above both (card-pairs.ts withoutEmptyOpenings): its thread's card.
    spans.forEach((s, n) => {
      const from = n ? spans[n - 1].end + 1 : 0;
      const thread = namedBy(n);
      if (s.line === undefined || used.has(n) || !thread || from >= s.start || pairs.owners[from] !== thread) return;
      const tag = lineOf(n);
      used.add(n);
      parts.set(`${n}`, { thread, ended: true, ...(tag ? { tag } : {}) });
      owner.fill(`${n}`, from, s.start);
    });
    for (const [n, from] of starts) {
      const tag = opening[n] === null && !used.has(n) ? lineOf(n) : undefined;
      if (!tag || from >= spans[n]!.start) continue;
      used.add(n);
      parts.set(`${n}`, { thread: tag.thread, ended: true, tag });
      owner.fill(`${n}`, from, spans[n]!.start);
    }
  } else {
    const ranges = partRanges(lines, spans), shared = new Map(sharedRuns(ranges.map((r) => r.own), lineOf).map((r) => [r.from, r.to]));
    spans.forEach((_s, n) => {
      // Words above the lines of two cards are drawn as the card that has them (card-merge-line.ts sharedRuns).
      const to = shared.has(n) ? shared.get(n) : n, c = to === undefined ? undefined : lineOf(to);
      const r = ranges[n];
      // No opening: a line with words of its own is its thread's card, a merge line too (the store files
      // those words once, as the answer on the thread it merges into); a line with none draws nothing.
      if (!c || !r.own) return;
      const key = `${to}`;
      parts.set(key, { thread: c.thread, ended: true, tag: c });
      owner.fill(key, r.from, r.to);
    });
  }
  // Words above a line that says they are no answer yet are the chat's alone (card-merge-line.ts isReceipt).
  for (const [key, p] of parts) if (p.tag && isReceipt(p.tag)) parts.delete(key);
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
    const part = p.owner ? parts.get(p.owner) : undefined;
    const text = blankTrimmed(p.lines);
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
 * How the turn's end reads a reply's lines (core/org/card-read-now.ts cardReadNow, with its switches on): CARD_SHOW_READ
 * with every line counting, written out with no spread (tests/core/org/reply-writers-guard.test.ts) and pinned equal to it
 * (tests/lib/card-chat-pieces.test.ts).
 */
export const REPLY_READ: Readonly<CardReadOptions> = { reply: true, under: true, said: true, request: true, underApart: true, mergeCloses: true, mergeRides: true };

/**
 * The merges the reply's own lines make, merged thread to target: the merge lines the read of each of its blocks keeps
 * (card-turn-blocks.ts messageBlocks, readCardTags, whose one-line-per-thread rule is card-merge-line.ts slotsAmong, the rule the turn's end writes by).
 * A merge line that read refuses (its slot taken twice, more than CARD_MAX lines) merges nothing here. Pure.
 */
export function replyMerges(raw: string, streaming = false): ReadonlyMap<string, string> {
  const merges = new Map<string, string>();
  if (!raw.includes(HEAD)) return merges;
  const { lines } = replyLines(raw, streaming);
  for (const block of messageBlocks(lines.join('\n'))) for (const c of readCardTags(block!, REPLY_READ).cards) if (c.merge && !merges.has(c.thread)) merges.set(c.thread, c.merge);
  return merges;
}

/** A reply as the chat draws it: its pieces, one card per reply it gives a thread, and which piece holds the reply's last words (`tail`). */
export interface ChatCards { pieces: ChatPiece[]; tail: number }

/**
 * The reply's pieces folded by its own merges (chatCardPieces, replyMerges, foldCardPieces); null: draw it as today. Pure.
 */
export function chatCards(raw: string, streaming = false, read: Readonly<CardReadOptions> = CARD_STREAM_READ): ChatCards | null {
  const pieces = chatCardPieces(raw, streaming, read);
  return pieces && foldCardPieces(pieces, replyMerges(raw, streaming));
}

/**
 * Which card each of the reply's parts on one thread is on (a key, the same for parts of one card), as they are one reply where
 * they are stored (core/org/turn-words.ts byRequest): all of them, a decision with what it came with, where none names a
 * Request; else each Request's own, the parts that name none, and a decision or a close by itself. One of those two is
 * stored below what the reply says after it, so nothing below joins it. Pure.
 */
function replyKeys(parts: readonly CardPiece[]): Map<CardPiece, string> {
  const named = parts.some((p) => p.tag && namesRequest(p.tag)), keys = new Map<CardPiece, string>();
  let ended = false;
  for (const [n, p] of parts.entries()) {
    const own = `${n}`, { tag } = p, ends = !!tag && (tag.state === 'needs' || closesNow(tag));
    // A part whose line is still being written, below an answer that names its Request, is most likely one more of those.
    const key = ended || (named && (ends || !tag)) ? own
      : !named || !tag ? ''
        : namesRequest(tag) ? JSON.stringify([[...(tag.continues ?? [])].sort((a, b) => a - b), tag.replaces ?? null, tag.byId?.continues ?? null, tag.byId?.replaces ?? null]) : '';
    keys.set(p, key);
    ended ||= ends && !named;
  }
  return keys;
}

/**
 * One card for all a reply says to one of a thread's Requests, and one for all its parts where a merge brings words in (in
 * one reply one thread draws ONE card: a merge into X beside X's answer must not draw a second card of
 * X). Answers that name different Requests, and a decision beside them, are replies of their own on the thread, so each is a card of its
 * own (several answers in one card would match none of the stored ones, and it would say "Not on the card"). Parts fold by what the reply itself wrote,
 * never by where the threads stand now: two parts of the same thread, or a part whose thread the reply's own merge
 * lines (`merges`: replyMerges) take into another one's, as the turn's end joins a merge line's words into the line it
 * keeps for the target (core/org/turn-words.ts cardsWithWords). A later merge or split never folds an old reply
 * again, so each card stays matched to the one box its words were filed in.
 *
 * A later part joins the first card of its reply, and the words written between them go inside the card with it, in
 * the order written, so no word reads after the part it came before (a card of another thread between them stays
 * after the folded card). The card is closed once every part of it is. It stands on the thread its parts land on once a
 * part of that thread is among them, with that thread's kept line (otherwise a merge part written first kept
 * the card on the merged thread, whose box is not at the row when the store refused the merge), the other threads
 * `joined`; else on the first part's thread and line. What the turn's end files on no card reads as words in place
 * (turn-words.ts cardsWithWords `dropped`), and so does what no line of the target takes: the part of a merge line or a
 * moved state line meeting a close on his words, or a decision with no words of its own.
 * `tail`: the piece that holds the last piece given, the one still written while the reply streams. A piece nothing
 * joins is given back as it is. Pure, shared with the web client.
 */
export function foldCardPieces(pieces: readonly ChatPiece[], merges: ReadonlyMap<string, string>): ChatCards {
  const landsOn = (t: string) => { let at = t; for (let n = 0; n < 8 && merges.has(at); n++) at = merges.get(at)!; return at; };
  const cardsGiven = pieces.filter((p): p is CardPiece => p.kind === 'card');
  // A plain state line of a thread merged away: the turn's end moves it to the target (linesAfterMerges).
  const moves = (p: CardPiece) => !!p.tag && plainStateLine(p.tag) && landsOn(p.thread) !== p.thread;
  // The line the turn's end keeps for each thread landed on (linesAfterMerges `kept`): its own first part that is no merge
  // line, else the first moved state line.
  const own = new Map<string, CardPiece>();
  for (const p of cardsGiven) if (!p.tag?.merge && landsOn(p.thread) === p.thread && !own.has(p.thread)) own.set(p.thread, p);
  const kept = new Map(own);
  for (const p of cardsGiven) if (moves(p) && !kept.has(landsOn(p.thread))) kept.set(landsOn(p.thread), p);
  // A merge line's or a moved state line's words join every line kept on the target that takes them (card-turn.ts takesTurnWords, the store's rule).
  const takesNoWords = (k: string) => { const at = kept.get(k); return !!at?.tag && !takesTurnWords({ ...at.tag, part: at.text }); };
  const onWords = (p: CardPiece, k: string) => k !== p.thread && (!!p.tag?.merge || moves(p)) && takesNoWords(k);
  // Where a merge brings words in, all the thread's parts are one reply.
  const merged = new Set(cardsGiven.filter((p) => p.tag?.merge || landsOn(p.thread) !== p.thread).map((p) => landsOn(p.thread)));
  const keys = new Map<ChatPiece, string>([...new Set(cardsGiven.map((p) => p.thread))].filter((t) => !merged.has(landsOn(t))).flatMap((t) => [...replyKeys(cardsGiven.filter((p) => p.thread === t))]));
  const out: ChatPiece[] = [];
  const made = new Set<ChatPiece>();
  let tail: ChatPiece | undefined;
  for (const given of pieces) {
    let p: ChatPiece = given;
    if (p.kind === 'card') {
      const k = landsOn(p.thread), key = keys.get(p);
      const i = out.findIndex((o) => o.kind === 'card' && landsOn(o.thread) === k && keys.get(o) === key);
      if (onWords(p, k)) p = { kind: 'words', text: p.text };
      else if (i >= 0) {
        const first = out[i] as CardPiece;
        const card: CardPiece = made.has(first) ? first : { ...first };
        made.add(card);
        if (key !== undefined) keys.set(card, key);
        // The words written since that card go inside it, in order; a card of another thread stays where it is.
        const between = out.slice(i + 1).filter((o) => o.kind === 'words');
        out.splice(i, out.length - i, card, ...out.slice(i + 1).filter((o) => o.kind !== 'words'));
        card.text = [card.text, ...between.map((w) => w.text), p.text].filter(Boolean).join('\n\n');
        card.closed = card.closed && p.closed;
        const was = card.thread;
        if (p.thread === k && was !== k) {
          // The target's own part joins: the card stands on it, with its kept line (none yet while it is written).
          const line = own.get(k)?.tag ?? p.tag;
          card.thread = k;
          if (line) card.tag = line; else delete card.tag;
        } else if (!card.tag && p.tag && p.thread === was) card.tag = p.tag;
        // In the order the parts were written: the card's own thread came before every thread it joined.
        const names = [was, ...(card.joined ?? []), p.thread].filter((t) => t !== card.thread);
        if (names.length) card.joined = [...new Set(names)]; else delete card.joined;
        tail = card;
        continue;
      }
    }
    out.push(p);
    tail = p;
  }
  // Words on both sides of what joined a card (or of a part read as words) stay one run.
  const folded = out.reduce<ChatPiece[]>((acc, p) => {
    const prev = acc[acc.length - 1];
    if (p.kind !== 'words' || prev?.kind !== 'words') { acc.push(p); return acc; }
    const run: ChatPiece = { kind: 'words', text: `${prev.text}\n\n${p.text}` };
    if (tail === p || tail === prev) tail = run;
    acc[acc.length - 1] = run;
    return acc;
  }, []);
  return { pieces: folded, tail: tail ? folded.indexOf(tail) : folded.length - 1 };
}
