/**
 * What of each finished turn the reader sees.
 *
 * The person reads a session for its answers. A coordinating session takes in
 * notices, peer messages and replies all day, and works through each with tool
 * calls and sends; shown row by row, that crowds out the few answers that are
 * for the person (2026-10-25, the user: "the user only gets the information they
 * need most"). So every finished turn takes one of three shapes:
 *  · hidden: a turn something else started (a notice, a peer, a trigger) that
 *    ended cleanly with the no-action line (turn-end-marker.ts): none of it shows,
 *    the timeline keeps a small "N turns hidden" toggle in its place;
 *  · answered: a turn that ended in an answer: everything before the answer
 *    (the message that started it unless a person wrote it, notices, tools,
 *    sends, narration) is one folded row, and the answer shows;
 *  · open: anything else (it ended in a tool call, an error, nothing): its words
 *    show, and its steps fold with the steps around them by the one rule of
 *    components/sessions/fold-rows.ts (a failure counts in the fold's header).
 * A person's own message always shows. Turns split at every row sent into the
 * session and at every row the CLI began a turn on from a line the chat hides
 * (`opensTurn`: a background agent's notification) or went on after a Stop hook's note
 * (`afterStop`), shownTurnStartsOf; a delivery
 * that came in while the session was still working (the rows before it end in a
 * tool call, not an answer) belongs to the turn it interrupted.
 * The live turn is the caller's to leave `open`. Pure: tests/web/turn-shape.test.ts.
 *
 * A session with questions shapes each question's turns on its own rows
 * (`pageOf`): one reply that answered two questions is cut into a part per
 * question (tagged-reply-split.ts), and a question sent while another turn ran
 * sits in the middle of that turn. Shaped over the whole transcript, the turn's
 * answer was the LAST part, so the part answering this question read as
 * narration before it and folded as "An update" (2026-11-04, the user: "why
 * this is update lol this is just an response"). Each question's turns are the
 * turns as its own page shows them, so a person's message is answered by the
 * last words filed under its own question.
 */
import { lastWordRow, readTurnMarker, shownTurnStartsOf, spanEndsInAnswer, type MarkerTurnMessage } from './turn-end-marker';
import { cliAddedOf } from '@open-walnut/walnut-added';

export type TurnKind = 'hidden' | 'answered' | 'open';

export interface TurnShape {
  /** Index of the row that opened the turn (the sent row, or the first row of a turn the CLI
   *  began on a hidden line); -1 when the window starts inside it, or when a row sent under
   *  another question opened it (pageOf). */
  start: number;
  /** First index after the turn. */
  end: number;
  /** A person wrote the opening row: it always shows. */
  byPerson: boolean;
  kind: TurnKind;
  /** The answer row, for `answered`; -1 otherwise. */
  answer: number;
  /** A caller's (watchedTurn): an answered turn it shows `open` (a reply the reader watched stream
   *  keeps its row): its last row before the answer that is a step (a call, or a line the CLI put
   *  in), so the rows up to there still fold as the reload's answered turn folds them (turnReadAt). */
  watchedStepsTo?: number;
}

export interface TurnShapeOptions {
  /** A row sent into the session (a person's, a peer's, a Walnut notice). */
  isSent: (m: MarkerTurnMessage, i: number) => boolean;
  /** A row a person wrote. */
  isPerson: (m: MarkerTurnMessage, i: number) => boolean;
  /** The marked answer passed the clean-turn rule (noActionRows). */
  isCleanNoAction: (i: number) => boolean;
  /** Removes the reply's question tag first (question-tag.ts). */
  stripTag?: (text: string) => string;
  /** The last turn is still running: it stays `open`. */
  streaming: boolean;
  /** The question a row is filed under (`''` = the main conversation). Each
   *  question's turns are shaped on its own rows; absent, every row is one page. */
  pageOf?: (i: number) => string;
}

/** A turn and the rows it holds (global indices, in order), when its question's
 *  rows interleave with another's; absent, it is the range start..end. */
export interface PagedTurnShape extends TurnShape {
  rows?: readonly number[];
}

export function shapeTurns(messages: readonly MarkerTurnMessage[], opts: TurnShapeOptions): PagedTurnShape[] {
  const pageOf = opts.pageOf;
  const whole = () => shapeRun(messages, opts).map(({ lead: _lead, ...t }) => t);
  if (!pageOf) return whole();
  const byPage = new Map<string, number[]>();
  messages.forEach((_, i) => {
    const key = pageOf(i);
    const list = byPage.get(key);
    if (list) list.push(i); else byPage.set(key, [i]);
  });
  if (byPage.size <= 1) return whole();
  // The newest turn is the one holding the newest row: only it may stay open while live.
  const lastPage = pageOf(messages.length - 1);
  const out: PagedTurnShape[] = [];
  // A row that starts a turn (turnStartsOf), whichever page it is filed under, read over the
  // whole transcript: a hidden start right after another page's sent row is still one.
  const sentAt = messages.map(() => false);
  const openerAt = new Set<number>();
  for (const b of shownTurnStartsOf(messages, opts.isSent)) {
    sentAt[b.at] = true;
    if (!b.sent) openerAt.add(b.at);
  }
  for (const [page, idx] of byPage) {
    const sub = idx.map((i) => messages[i]);
    const at = (j: number) => idx[j];
    // A row sent under another question between two of this page's rows started the
    // turn the later one belongs to: the main conversation's words after it answer it,
    // never narration of the turn before (2026-11-12: an untagged reply to a question
    // folded as "An update" with the next one's).
    const cutBefore = (j: number) => {
      for (let g = at(j - 1) + 1; g < at(j); g++) if (sentAt[g]) return true;
      return false;
    };
    const shapes = shapeRun(sub, {
      ...opts,
      isSent: (m, j) => opts.isSent(m, at(j)),
      isPerson: (m, j) => opts.isPerson(m, at(j)),
      isCleanNoAction: (j) => opts.isCleanNoAction(at(j)),
      streaming: opts.streaming && page === lastPage,
    }, cutBefore, (j) => openerAt.has(at(j)));
    for (const t of shapes) {
      const first = t.lead;
      const rows = idx.slice(first, t.end);
      out.push({
        start: t.start >= 0 ? at(t.start) : -1,
        end: rows.length > 0 ? rows[rows.length - 1] + 1 : (t.start >= 0 ? at(t.start) + 1 : 0),
        byPerson: t.byPerson,
        kind: t.kind,
        answer: t.answer >= 0 ? at(t.answer) : -1,
        rows,
      });
    }
  }
  // Transcript order by each turn's first row: callers read the last one as the newest.
  const firstRow = (t: PagedTurnShape) => (t.rows && t.rows.length > 0 ? t.rows[0] : Math.max(t.start, 0));
  return out.sort((a, b) => firstRow(a) - firstRow(b));
}

/** A turn and the index of its first row (its sent row, else the first it holds). */
type RunShape = TurnShape & { lead: number };

/** A row the turn rule counts, though the CLI put it in. */
const STEP_ROW = { role: 'user' } as const;
/**
 * How the turn rule reads a row here (turn-end-marker.ts lastWordRow's view): a loaded skill's text
 * (walnut-added.ts cliAddedOf, kind `skill`) counts as a row of the turn, every other row as it is.
 */
function stepRow(m: MarkerTurnMessage): Pick<MarkerTurnMessage, 'role' | 'systemVariant' | 'tools' | 'injected'> {
  if (m.role !== 'user' || !m.injected) return m;
  const added = cliAddedOf(m.text ?? '');
  return added && added !== 'message' && added.kind === 'skill' ? STEP_ROW : m;
}

function shapeRun(
  messages: readonly MarkerTurnMessage[],
  opts: TurnShapeOptions,
  cutBefore?: (i: number) => boolean,
  openerAt?: (i: number) => boolean,
): RunShape[] {
  const stripTag = opts.stripTag ?? ((t: string) => t);
  // Where a turn starts: a row sent into the session (`sent`), a row the CLI began a turn on
  // from a line the chat hides (`opensTurn`: the row is the turn's first, and its start), or
  // a row a send filed elsewhere came right before (`cut`: the turn has no opening row of its
  // own here, start -1).
  // `openerAt` names the hidden starts of rows filed apart from their neighbours (a question's page), which
  // the whole transcript already read.
  const startAt = new Map((openerAt
    ? messages.flatMap((m, i) => (m.role === 'user' && opts.isSent(m, i) ? [{ at: i, sent: true }] : openerAt(i) ? [{ at: i, sent: false }] : []))
    : shownTurnStartsOf(messages, opts.isSent)).map((b) => [b.at, b]));
  // `opener`: a hidden start, where the CLI began a turn, so the turn before it was over.
  type Seg = { from: number; lead: number; to: number; start: number; opener: boolean };
  const bounds: { at: number; sent: boolean; start: number; opener: boolean }[] = [];
  messages.forEach((_m, i) => {
    const own = startAt.get(i);
    if (own) bounds.push({ at: i, sent: own.sent, start: i, opener: !own.sent });
    else if (i > 0 && cutBefore?.(i)) bounds.push({ at: i, sent: false, start: -1, opener: false });
  });
  // `from` is the opening row (-1: none); `lead` the turn's first row.
  const segs: Seg[] = [];
  if (messages.length > 0 && (bounds.length === 0 || bounds[0].at > 0)) segs.push({ from: -1, lead: 0, to: bounds[0]?.at ?? messages.length, start: -1, opener: false });
  bounds.forEach((b, k) => segs.push({ from: b.sent ? b.at : -1, lead: b.at, to: k + 1 < bounds.length ? bounds[k + 1].at : messages.length, start: b.start, opener: b.opener }));
  const firstOf = (seg: { from: number; lead: number }) => (seg.from >= 0 ? seg.from + 1 : seg.lead);

  // The server's turn rule (turn-end-marker.ts lastWordRow, spanEndsInAnswer), on rows lo..to-1: a
  // line the CLI put in (a Stop hook's sent-back note) is no word of the turn. A second copy here read
  // that note as one, so a peer's note after a turn Walnut sent back joined it, and the first reply
  // folded away with its thread lines (2026-12-10).
  // A loaded skill's text is no such note: the session reads it and goes on, and nothing folded an
  // answer to it away, so the words before it are a step, never the answer (stepRow; 2026-12-11: a
  // running turn's words, the skill it loaded and its calls stopped folding together).
  const lastRowOf = (lo: number, to: number): number => lastWordRow(messages, lo - 1, to, stepRow);
  const endsInAnswer = (seg: Seg): boolean => spanEndsInAnswer(messages, firstOf(seg) - 1, seg.to, stepRow);

  // Chains of segments: a delivery mid-work joins the turn it interrupted.
  const chains: Seg[] = [];
  segs.forEach((seg, k) => {
    const prev = chains[chains.length - 1];
    const person = seg.from >= 0 && opts.isPerson(messages[seg.from], seg.from);
    if (prev && !person && !seg.opener && !endsInAnswer(segs[k - 1])) prev.to = seg.to;
    else chains.push({ ...seg });
  });

  return chains.map((c, k) => {
    const byPerson = c.from >= 0 && opts.isPerson(messages[c.from], c.from);
    const base = { start: c.start, end: c.to, byPerson, kind: 'open' as TurnKind, answer: -1, lead: c.from >= 0 ? c.from : c.lead };
    if (k === chains.length - 1 && opts.streaming) return base;
    const last = lastRowOf(firstOf(c), c.to);
    if (last < 0) return base;
    const final = messages[last];
    if (final.role !== 'assistant' || (final.tools?.length ?? 0) > 0) return base;
    const read = readTurnMarker(stripTag(final.text ?? ''));
    if (read.noAction && opts.isCleanNoAction(last)) {
      return byPerson ? { ...base, kind: 'answered' as TurnKind, answer: last } : { ...base, kind: 'hidden' as TurnKind };
    }
    if (!read.text.trim()) return base;
    return { ...base, kind: 'answered' as TurnKind, answer: last };
  });
}

/** The rows a turn holds (global indices, in order): its page's rows, or the range start..end. */
export function turnRows(t: PagedTurnShape): readonly number[] {
  return t.rows ?? Array.from({ length: t.end - Math.max(t.start, 0) }, (_, k) => Math.max(t.start, 0) + k);
}

/** A turn's last row. */
export function lastRowOfTurn(t: PagedTurnShape): number {
  return t.rows && t.rows.length > 0 ? t.rows[t.rows.length - 1] : t.end - 1;
}

/**
 * A finished turn whose answer the reader watched stream, as the view that watched it keeps it until a
 * later turn begins (SessionChatHistory `watchedReplies`): `open`, so the answer keeps the row it
 * streamed in, with `watchedStepsTo` its last row before the answer that shows the turn went on past
 * words: a call, or a line the CLI put in (a Stop hook's note that sent the reply back to be checked).
 * A reload, which watched nothing, reads the same turn `answered`; `turnReadAt` reads the rows up to
 * there as that answered turn does, so live and reload fold them alike.
 */
export function watchedTurn<T extends PagedTurnShape>(t: T, messages: readonly MarkerTurnMessage[]): T {
  if (t.kind !== 'answered') return t;
  let stepsTo = -1;
  for (const g of turnRows(t)) {
    if (g >= t.answer) continue;
    const m = messages[g];
    if ((m.tools?.length ?? 0) > 0 || (m.role === 'user' && m.injected)) stepsTo = g;
  }
  return { ...t, kind: 'open', answer: -1, watchedStepsTo: stepsTo };
}

/**
 * How the fold rule (fold-rows.ts joinsQuiet) reads row `g` of turn `t`: its turn's kind and whether
 * the row comes before the turn's answer. The one read the live view and a reload share: a watched
 * turn's rows up to its last step read as the answered turn a reload sees (2026-12-12 QA: a reply a
 * Stop hook sent back to be checked, then answered again after a read, kept its own row live and
 * folded into the turn's steps after a reload).
 */
export function turnReadAt(t: TurnShape, g: number): { turn: TurnKind; beforeAnswer: boolean } {
  if (t.watchedStepsTo !== undefined && g <= t.watchedStepsTo) return { turn: 'answered', beforeAnswer: true };
  return { turn: t.kind, beforeAnswer: t.kind === 'answered' && g < t.answer };
}
