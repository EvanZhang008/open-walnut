/**
 * Passage extraction for embedding.
 *
 * Three invariants, all machine-checked by tests:
 *
 *  - COVER  — every non-whitespace character of title+summary+note appears in
 *    at least one passage from `coverFrom` onward. When the per-doc cap forces
 *    text out, the dropped amount comes back as `droppedChars`; it is never
 *    silently discarded. This exists because the previous single-passage branch
 *    embedded `head + note.slice(0, 1400)` and threw the rest away: a 22KB task
 *    note reached the vector at 3.4%, and the terms that mattered were in the
 *    96.6%.
 *
 *  - RECALL — `passages[0]` always carries body text when a body exists. The
 *    semantic RECALL lane scans ONLY seq 0 (embed-worker.ts, level-0 matrix),
 *    while rescore takes the max cosine over every seq. So seq 0 decides which
 *    documents can be DISCOVERED, and the old chunked layout (seq 0 = title +
 *    summary, body starting at seq 1) would have made recall strictly worse for
 *    every newly chunked kind. seq 0 is therefore a DIGEST that deliberately
 *    overlaps the cover — overlap is free under a max-cosine rescore.
 *
 *  - BUDGET — every emitted passage fits the embedder's char cap AND the
 *    tokenizer's 512-token cap, for any script. Sizing by characters alone was
 *    wrong for CJK: at roughly one token per character a 1400-char Chinese
 *    chunk was truncated to ~512 characters of content, and because the model
 *    pools on the last token the resulting vector silently described only the
 *    prefix.
 */

import { budgetedEnd, estimateTokens, PASSAGE_MAX_CHARS, PASSAGE_TOKEN_BUDGET } from './passage-budget.js';
import { SMALL_CHUNK_CHARS, splitAtAnchors, textRank } from './split-anchors.js';
import { splitFromStart } from './split-from-start.js';

export {
  CHARS_PER_TOKEN_CJK, CHARS_PER_TOKEN_OTHER, estimateTokens, PASSAGE_MAX_CHARS, PASSAGE_TOKEN_BUDGET,
} from './passage-budget.js';
export { splitAtAnchors as splitToBudget } from './split-anchors.js';

/** Share of seq 0's budget the note lead owns and the head can never eat. */
export const SEQ0_LEAD_SHARE = 0.35;
/** Cost budget, not a correctness property: see `droppedChars`. */
export const MAX_CHUNKS_PER_DOC = 40;
/** Back-compat alias — `MAX_CHUNKS_PER_DOC` counts passages including seq 0. */
export const DEFAULT_MAX_PASSAGES = MAX_CHUNKS_PER_DOC;

/**
 * `db.ts` gates on it and drops `doc_vec` when it moves, and embedding an index
 * again takes weeks: bump it only when the stored vectors must go (a digest of
 * another make, a vector that no longer means its passage's text).
 *
 * A change to where chunks begin and end is not one of those, since 2026-12-24:
 * every vector written since 2026-12-14 names its text (doc_vec.pkey), a doc
 * that does not change keeps the chunks it was embedded in (each still a piece
 * of its text), and a doc that changes is laid out anew. The splitters:
 *   from the start (until 2026-12-24)  split-from-start.ts, read for rows without a key
 *   at anchors                         split-anchors.ts
 *
 * v1 = head + note.slice(0, 1400) for unchunked kinds, head-only seq 0 for
 *      chunked kinds.
 * v2 = digest seq 0 + full cover, token-budgeted, every kind.
 */
export const PASSAGE_POLICY_VERSION = 2;

/**
 * Which side survives `maxPassages`.
 *  - `tail`   chronological bodies (session transcripts): the newest turns are
 *             what a query is about, and the serializer already feeds a tail
 *             window.
 *  - `spread` structured bodies (task notes, markdown): the goal sits at the
 *             top and the log at the bottom, so BOTH ends matter. Keeps the
 *             first and last chunk unconditionally and a share of the middle,
 *             chosen by the chunks' own text (lowestRanked).
 */
export type OverflowPolicy = 'tail' | 'spread';

export interface PassagePolicy {
  /** Total passages including seq 0. */
  maxPassages: number;
  overflow: OverflowPolicy;
}

export const DEFAULT_PASSAGE_POLICY: PassagePolicy = {
  maxPassages: MAX_CHUNKS_PER_DOC,
  overflow: 'spread',
};

export interface PassageSource {
  title: string;
  summary?: string;
  note?: string;
}

export interface PassageSet {
  passages: string[];
  /** First passage that participates in the COVER. 1 when `passages[0]` is a
   *  digest; 0 when the whole document fit one passage, so no near-duplicate
   *  vector is stored for the ~4.7k short docs that dominate a real index. */
  coverFrom: 0 | 1;
  /** Non-whitespace characters the per-doc cap dropped. 0 for every document
   *  inside budget — this is the COVER invariant, as a number a test can read. */
  droppedChars: number;
}

function nonWhitespaceCount(text: string): number {
  let n = 0;
  for (const ch of text) if (!/\s/.test(ch)) n++;
  return n;
}

/** Last word boundary in the final `tailShare` of [start, end), or -1. */
function wordBoundaryBefore(text: string, start: number, end: number): number {
  const window = Math.floor((end - start) * 0.15);
  for (let i = end - 1; i >= end - window && i > start; i--) {
    if (/\s/.test(text[i]!)) return i;
  }
  return -1;
}

/**
 * Clip to a budget, preferring a word boundary in the last 15% so a digest does
 * not end mid-word. Used ONLY for the digest and for queries — never for a
 * cover chunk, because clipping a cover chunk would lose text.
 */
export function clipToTokenBudget(
  text: string,
  tokenBudget: number,
  charBudget: number = PASSAGE_MAX_CHARS,
): string {
  if (tokenBudget <= 0 || charBudget <= 0) return '';
  const end = budgetedEnd(text, 0, tokenBudget, charBudget);
  if (end >= text.length) return text;
  const boundary = wordBoundaryBefore(text, 0, end);
  return text.slice(0, boundary > 0 ? boundary : end).trimEnd();
}

/**
 * The `spread` cap's choice until 2026-12-24 (passagesFromStart): the first and the last, striding the middle.
 * Returns INDICES rather than slices so the caller can count what was dropped
 * without comparing chunk text — two chunks can legitimately be identical
 * (repeated log lines), and a text-based set would report the duplicate as kept.
 */
function spreadIndices(n: number, room: number): number[] {
  if (room <= 0) return [];
  if (room === 1) return [0];
  const picked: number[] = [];
  const seen = new Set<number>();
  for (let i = 0; i < room; i++) {
    const idx = Math.round((i * (n - 1)) / (room - 1));
    if (seen.has(idx)) continue;
    seen.add(idx);
    picked.push(idx);
  }
  return picked;
}

/**
 * The `spread` cap's choice: the first chunk, the last one, and between them the ones whose own text
 * ranks lowest, in order. Read from the text, like the boundaries: one more chunk changes one of the
 * choices, where an even stride over n chunks moves with n (made-up notes of 80,000 and 150,000
 * characters, 40 changes each: 88 and 205 passages embedded with the stride, 43 and 33 with this).
 */
function lowestRanked(chunks: readonly string[], room: number): number[] {
  if (room <= 0) return [];
  const last = chunks.length - 1;
  if (room === 1 || last === 0) return [0];
  const middle = chunks.slice(1, -1).map((text, i) => ({ i: i + 1, rank: textRank(text) }));
  middle.sort((a, b) => a.rank - b.rank || a.i - b.i);
  return [0, ...middle.slice(0, room - 2).map((m) => m.i), last].sort((a, b) => a - b);
}

/** The document fits one passage: its digest is its cover. */
export function fitsOnePassage(doc: PassageSource): boolean {
  let chars = 0;
  for (const s of [doc.title, doc.summary, doc.note]) if (s?.trim()) chars += s.length + (chars > 0 ? 2 : 0);
  return chars <= PASSAGE_MAX_CHARS && estimateTokens(docTextOf(doc)) <= PASSAGE_TOKEN_BUDGET;
}

const docTextOf = (doc: PassageSource): string =>
  [doc.title, doc.summary, doc.note].filter((s) => s?.trim()).join('\n\n');

/** How a document's text becomes chunks, and which of them a `spread` cap keeps. */
interface Splitter {
  split(head: string, note: string): string[];
  spread(chunks: readonly string[], room: number): number[];
}

const BY_ANCHORS: Splitter = {
  // The head on its own once it is worth a chunk: a new summary then moves no boundary of the note,
  // and a turn gone off the front of a session none of the head.
  split: (head, note) => (head && note && head.length >= SMALL_CHUNK_CHARS
    ? [...splitAtAnchors(head), ...splitAtAnchors(note)]
    : splitAtAnchors([head, note].filter((s) => s).join('\n\n'))),
  spread: lowestRanked,
};

const FROM_START: Splitter = {
  split: (head, note) => splitFromStart([head, note].filter((s) => s).join('\n\n')),
  spread: (chunks, room) => spreadIndices(chunks.length, room),
};

/** A document's passages: the digest, then the cover. */
export function passagesForDoc(doc: PassageSource, policy?: Partial<PassagePolicy>): PassageSet {
  return layOut(doc, policy, BY_ANCHORS);
}

/** The passages the splitter before 2026-12-24 made (split-from-start.ts): what the position of a
 *  stored vector without a key means, and nothing else. */
export function passagesFromStart(doc: PassageSource, policy?: Partial<PassagePolicy>): PassageSet {
  return layOut(doc, policy, FROM_START);
}

function layOut(doc: PassageSource, policy: Partial<PassagePolicy> | undefined, splitter: Splitter): PassageSet {
  const { maxPassages, overflow } = { ...DEFAULT_PASSAGE_POLICY, ...policy };
  const title = doc.title?.trim() ? doc.title : '';
  const summary = doc.summary?.trim() ? doc.summary : '';
  const note = doc.note?.trim() ? doc.note : '';
  const docText = docTextOf(doc);
  if (!docText.trim()) return { passages: [], coverFrom: 0, droppedChars: 0 };

  // Collapse: the whole document fits one passage, so the digest IS the cover.
  // Without this every short doc would store two near-identical vectors.
  if (
    estimateTokens(docText) <= PASSAGE_TOKEN_BUDGET
    && docText.length <= PASSAGE_MAX_CHARS
  ) {
    return { passages: [docText], coverFrom: 0, droppedChars: 0 };
  }

  // seq 0 — the digest. The head is clipped so it can never eat the note's
  // share: a task title+summary reaches 14,390 chars in real data, which would
  // leave zero room for the body and reproduce the original bug one field over.
  const headText = [title, summary].filter((s) => s).join('\n');
  const leadReserve = note ? Math.ceil(PASSAGE_TOKEN_BUDGET * SEQ0_LEAD_SHARE) : 0;
  const headCharCap = note
    ? Math.floor(PASSAGE_MAX_CHARS * (1 - SEQ0_LEAD_SHARE))
    : PASSAGE_MAX_CHARS;
  const head = clipToTokenBudget(
    headText,
    PASSAGE_TOKEN_BUDGET - leadReserve,
    headCharCap,
  );
  // The "- 1" reserves a token for the '\n' joiner. estimateTokens ceils the
  // non-CJK count, so tokens(a) + tokens(b) can be ONE BELOW tokens(a + sep + b)
  // when a's remainder is exact — without this reservation the digest lands a
  // single token over budget, which a fuzz case caught at 481 of 480.
  const lead = note
    ? clipToTokenBudget(
      note,
      PASSAGE_TOKEN_BUDGET - estimateTokens(head) - 1,
      PASSAGE_MAX_CHARS - head.length - 1,
    )
    : '';
  const digest = [head, lead].filter((s) => s).join('\n');

  // seq 1..n — the cover. Split over the WHOLE doc text, including title and
  // summary, so a clipped head is still reachable.
  const chunks = splitter.split([title, summary].filter((s) => s).join('\n\n'), note);
  const room = Math.max(1, maxPassages - 1);
  let keptIdx: number[];
  if (chunks.length <= room) {
    keptIdx = chunks.map((_, i) => i);
  } else if (overflow === 'tail') {
    keptIdx = Array.from({ length: room }, (_, i) => chunks.length - room + i);
  } else {
    keptIdx = splitter.spread(chunks, room);
  }

  const keptSet = new Set(keptIdx);
  let droppedChars = 0;
  for (let i = 0; i < chunks.length; i++) {
    if (!keptSet.has(i)) droppedChars += nonWhitespaceCount(chunks[i]!);
  }

  return {
    passages: [digest, ...keptIdx.map((i) => chunks[i]!)],
    coverFrom: 1,
    droppedChars,
  };
}
