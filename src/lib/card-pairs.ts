/**
 * Which words of a turn belong to which thread when it holds opening lines
 * (`<walnut-card open="th-..."/>`, lib/card-tag.ts; experiment threads_card_stream): the one rule
 * the server's reader (readCardTags `part`, readCardTurn) and the live card in the browser
 * (cardStreamParts) go through, so the words a card shows while they are written are the words it keeps.
 *
 * Span by span (card-tag.ts cardSpans), over the turn's messages in order (a tool call between two
 * messages splits nothing: `carry` takes the state from one message to the next):
 *  - an opening starts its thread's words; they run to the next opening line or the next end line
 *    of any thread, across messages;
 *  - an end line of a thread whose words are not taken yet takes them, wherever it stands after
 *    them: right below (the usual pair), or with the other lines at the end of the reply (open A,
 *    words, open B, words, then A's line and B's line);
 *  - with `mergeCloses` (the server's readers: CardReadOptions), a merge line (`thread="B" merge="A"`)
 *    standing right in A's open words takes them as A's own end line would (B joins A, and the words
 *    answer what B brought there: QA r13), but only when no later line of A closes that pair in the
 *    turn, in that message or a later one: then A's own line keeps its words, as without it (review
 *    answer-once r1, B1). Decided when the pair is settled (A opened again, or the turn's last
 *    message), so a claim of an earlier message is granted in its own read (`granted`, card-turn.ts);
 *  - an opening with nothing but blank lines between it and its own thread's end line opens nothing
 *    (withoutEmptyOpenings; 2026-12-24, real use: answers written above such a pair, 17 of 19 of them on
 *    no card): the line is read as one written with no opening, and takes the words above it back to
 *    the tag before it (card-tag.ts partRanges). In a reply that opens other threads too, only words
 *    outside every thread's words: those of another thread, or below a malformed opening, stay where
 *    they are, and the reply is told that an opening goes above its words;
 *  - every other end line takes no words: text outside every thread's words is no card's.
 * The faults, each putting the words it bounds on no card, told once (CardFault), never the whole
 * reply in their place (2026-12-05 review, M1: another thread's words never land on a card):
 *  - an opening whose thread has no end line by the turn's end (`last`);
 *  - one thread opened twice in ONE message (the second opening's words and the end line after it
 *    are not read, so the first stays the card: two end lines naming one thread would drop both). The
 *    turn's end cuts such a message in blocks first (card-turn-blocks.ts), so there it is only a block
 *    below its thread's decision, merge or close line, which stays its last. An
 *    opening in a LATER message of the turn than its thread's last one starts a new pair for it
 *    (2026-12-05, real use: an interim message before the tool calls, then the final reply): its
 *    words are that message's part, and nothing is told; left open, it is an opening left open as
 *    any other. A later message's line for a thread an earlier message's pair closed, with no opening
 *    before it there (review r5, F1), takes the words above it in that message, back to the tag
 *    before it, as its part the same way. How a message's part joins the earlier ones is the turn's
 *    rule, never this one's (card-turn.ts joinTurnWords: added below a result, in place of holding
 *    words or of words it rewrites; 2026-12-06), and a later pair or line with no words gives only
 *    its state and latest (review r5, F2);
 *  - an opening that names no thread id, or carries other attributes;
 *  - a line of a thread the turn never opened where its words were lost or misplaced (review round
 *    2, L6), named with where they went, so the session can give them again: it stands in the words
 *    of a thread whose own line never comes (they went on no card), or it says a result (answered,
 *    done, needs) right below another thread's line (on that card) or below words after a closed
 *    pair (on no card). A line that only moves a state (working, waiting) needs no words, nor does
 *    a merge line or a close on his words (`words="..."`); and a turn whose opening was malformed is
 *    told that fault instead.
 * Pure; imports only the turn's join rule: card-tag.ts imports this.
 */
import type { CardFault, CardSpan } from './card-tag.js';
import { joinLeftOpen } from './card-turn-join.js';

const THREAD_ID = /^th-[0-9a-f]{6,32}$/u;
const OPEN_ATTR = /\sopen="([^"]*)"/u;
const HAS_THREAD = /\sthread="/u;
const ALONE = /^<walnut-card\s+open="[^"]*"\s*\/>$/u;
const NAMED = /\sthread="([^"]*)"/u;
/** An end line that needs no words of its own: a merge, or a close on his words. */
const NO_WORDS = /\s(?:merge|words)="/u;
const MERGE_INTO = /\smerge="([^"]*)"/u;
/** An end line that says a result: it has words for him. */
const RESULT = /\sstate="(?:answered|done|needs)"/u;

/** A span read as an opening line: its thread, a fault, or null for any other card tag. */
export type Opening = { thread: string } | { fault: CardFault } | null;

/**
 * Whether one whole card tag is an opening line. A tag with `open` and no `thread` is one; with
 * `thread` it is an end line, whose reader refuses `open` as it refuses any unknown attribute. Pure.
 */
export function openingOf(tag: string): Opening {
  const flat = tag.replace(/\s+/gu, ' ').trim();
  const value = OPEN_ATTR.exec(flat)?.[1];
  if (value === undefined || HAS_THREAD.test(flat)) return null;
  const thread = THREAD_ID.test(value) ? value : undefined;
  if (!ALONE.test(flat)) return { fault: { ...(thread ? { thread } : {}), error: `an opening line is <walnut-card open="th-..."/> alone, with no other attribute: the words after it went on no card` } };
  if (!thread) return { fault: { error: `an opening line names a thread id Walnut gave you (th- and hex digits), not ${JSON.stringify(value)}: the words after it went on no card` } };
  return { thread };
}

/** A span's tag, its lines joined. Pure. */
export const tagText = (lines: readonly string[], s: CardSpan): string => lines.slice(s.line ?? s.start, s.end + 1).map(bare).join('\n');

/**
 * The spans with each opening that opens nothing (only blank lines between it and its own thread's end
 * line) made one with that line, for every reader that asks whose words are whose. Pure.
 */
export function withoutEmptyOpenings(lines: readonly string[], spans: readonly CardSpan[]): CardSpan[] {
  const out: CardSpan[] = [];
  for (const s of spans) {
    const over = out[out.length - 1];
    const o = over?.closed && s.closed ? openingOf(tagText(lines, over)) : null;
    const own = o && 'thread' in o && NAMED.exec(tagText(lines, s))?.[1] === o.thread && !lines.slice(over!.end + 1, s.start).some((l) => l.trim());
    if (own) out[out.length - 1] = { ...s, start: over!.start, line: s.start };
    else out.push(s);
  }
  return out;
}

/** `carry` with the threads this message's lines closed right under their own opening. The same one when there are none. Pure. */
export function withHad(carry: PairCarry, lines: readonly string[], spans: readonly CardSpan[]): PairCarry {
  const had = spans.flatMap((s) => (s.line === undefined ? [] : [NAMED.exec(tagText(lines, s))![1]!])).filter((t) => !carry.had?.includes(t));
  return had.length ? { ...carry, had: [...new Set([...(carry.had ?? []), ...had])] } : carry;
}

/** What a turn's earlier messages leave open for the next one (readCardTurn). */
export interface PairCarry {
  /** Each thread opened so far: its words, a chunk per message, and whether its end line took them. */
  /** `before`: the words of a pair of it an earlier message left open: the first of its words (segWords). */
  segs: Array<{ thread: string; chunks: string[]; taken: boolean; before?: string }>;
  /** The thread whose words the text goes on now (-1: none). */
  current: number;
  /** Threads opened a second time: the next end line of each is not read. */
  again: string[];
  /**
   * Lines of threads never opened, told at the turn's end: `inside`, the line stood in the words of
   * thread `into` (lost only when that thread's line never comes); else its words went on `into`'s
   * card, or on no card (''). `above`: its opening stood right over it, under so many lines with words.
   */
  unopened: Array<{ thread: string; into: string; inside: boolean; above?: number }>;
  /** Threads whose opening stood right over their own line (withoutEmptyOpenings): a later line of one takes the words above it, as a thread's whose pair closed. */
  had?: string[];
  /** The span before the next one was an end line that took this thread's words, with nothing between ('' otherwise). */
  justTook: string;
  /** An opening of the turn was malformed: that fault is told, never a missing opening beside it. */
  malformed: boolean;
  /** The words now are a pair's that is not read (a thread opened again, a malformed opening): no one's, never outside. */
  broken?: boolean;
  /** The turn's message being read (card-turn.ts readCardTurn sets it), for the merge claims made in it. */
  msg?: number;
  /**
   * Merge lines standing in an open pair of their target (`mergeCloses`): `by`, the merge line's own thread, of
   * message `msg`, span `span`; `into`, the target. Pending until settled: A's own later line voids it; A opened
   * again or the turn's last message grants it (`granted`: its words are the merge line's part).
   */
  claims?: MergeClaim[];
}

/** A merge line's claim on its target's open words (PairCarry.claims). */
export interface MergeClaim { by: string; into: string; msg: number; span: number; granted?: string }

export const emptyCarry = (): PairCarry => ({ segs: [], current: -1, again: [], unopened: [], justTook: '', malformed: false });
/**
 * Whether the turn's later messages are read by pairs too: an earlier one opened a thread. One rule
 * for the whole turn, so words after a closed pair are no card's in the next message as in the same
 * one (review round 2: they took the next line positionally there), and a line of a thread never
 * opened is told at the turn's end wherever it stands. Pure.
 */
export const carryActive = (c: PairCarry | undefined): boolean => !!c && c.segs.length > 0;

export interface Pairs {
  /** Each end span's words ('' for none), by span index; undefined for an opening. */
  parts: Array<string | undefined>;
  /** End spans that are not read: each closes a second opening of a thread. */
  dropped: Set<number>;
  faults: CardFault[];
  /** The state after these lines, for the turn's next message. */
  carry: PairCarry;
  /** This message's text outside every thread's words, its tags left out (card-turn.ts turnTextOutsidePairs). */
  outside: string;
  /**
   * Whose each line of the message is, by line index: a thread's id (its words), '' (outside every
   * thread's words) or null (a tag's line, or words of a pair that is not read). The chat draws a
   * reply's parts where they stand from it (card-chat-pieces.ts), by this one rule.
   */
  owners: Array<string | null>;
}

const bare = (l: string) => l.replace(/\r$/u, '');
/** A thread's words: its chunks, each trimmed, a blank line between messages. Pure. */
export const segText = (seg: { chunks: readonly string[] }): string => seg.chunks.map((c) => c.trim()).filter(Boolean).join('\n\n');
/** Its words whole: what an earlier message of the turn left open, then these, by the turn's one rule (card-turn-join.ts). Pure. */
export const segWords = (seg: { chunks: readonly string[]; before?: string }): string => joinLeftOpen(seg.before, segText(seg));

/**
 * The pairs of one message's lines. `spans`: every card tag (cardSpans); `opening`: each span read
 * with openingOf (null for an end line or a tag that is not closed); `tagOf`: a span's whole text;
 * `carry`: what the turn's earlier messages left (never changed: a new one is returned); `last`:
 * this is the turn's last message, so a thread's words with no end line are a fault. Pure.
 */
export function cardPairs(lines: readonly string[], spans: readonly CardSpan[], opening: readonly Opening[], tagOf: (s: CardSpan) => string, carry: PairCarry = emptyCarry(), last = true, mergeCloses = false, noClaim: ReadonlySet<number> = new Set()): Pairs {
  const c: PairCarry = { segs: carry.segs.map((x) => ({ ...x, chunks: [...x.chunks] })), current: carry.current, again: [...carry.again], unopened: [...(carry.unopened ?? [])], justTook: carry.justTook ?? '', malformed: !!carry.malformed, ...(carry.had ? { had: carry.had } : {}), ...(carry.broken ? { broken: true } : {}), ...(carry.msg !== undefined ? { msg: carry.msg } : {}), ...(carry.claims?.length ? { claims: carry.claims.map((x) => ({ ...x })) } : {}) };
  const outside: string[] = [];
  const parts: Array<string | undefined> = [];
  const dropped = new Set<number>();
  const faults: CardFault[] = [];
  const owners = new Array<string | null>(lines.length).fill(null);
  const msg = c.msg ?? 0;
  // A pending claim on `into`'s pair is settled: granted (its words the merge line's part), or void (its own line took them).
  const settle = (into: string, grant: boolean): void => {
    const k = c.claims?.findIndex((x) => x.into === into && x.granted === undefined) ?? -1;
    if (k < 0) return;
    const claim = c.claims![k]!;
    const seg = c.segs.find((x) => x.thread === into);
    if (!grant || !seg) { c.claims!.splice(k, 1); return; }
    const words = segWords(seg);
    seg.taken = true;
    claim.granted = words;
    if (claim.msg === msg) parts[claim.span] = words;
  };
  // The threads this message opened: a second opening of one of them is a fault; of any other, a start over.
  const openedHere = new Set<string>();
  // The threads whose words an end line of this message took: a second line for one is no start over.
  const takenHere = new Set<string>();
  // This message's text goes on the thread open now, a chunk of its own.
  let chunk: string[] | null = null;
  const flush = () => { if (chunk && c.current >= 0) c.segs[c.current].chunks.push(chunk.join('\n')); chunk = null; };
  const onText = (from: number, to: number) => {
    if (to <= from) return;
    if (lines.slice(from, to).some((l) => l.trim())) c.justTook = '';
    const whose = c.current >= 0 ? c.segs[c.current].thread : c.broken ? null : '';
    owners.fill(whose, from, to);
    if (c.current < 0) { if (!c.broken) outside.push(...lines.slice(from, to).map(bare)); return; }
    (chunk ??= []).push(...lines.slice(from, to).map(bare));
  };
  let pos = 0;
  spans.forEach((s, n) => {
    // Where this span's words start, and what of them went outside: a line that starts its thread over takes them (F1).
    const from = pos;
    const outAt = outside.length;
    onText(pos, s.start);
    pos = s.end + 1;
    const o = opening[n];
    if (o) {
      parts[n] = undefined;
      flush();
      c.current = -1;
      c.justTook = '';
      delete c.broken;
      if ('fault' in o) { faults.push(o.fault); c.malformed = true; c.broken = true; return; }
      const prior = c.segs.findIndex((x) => x.thread === o.thread);
      if (prior >= 0 && !openedHere.has(o.thread)) {
        // A merge line's claim on its earlier pair: no line of its own closed that pair, so the merge did (mergeCloses).
        settle(o.thread, true);
        // Opened in an earlier message of the turn: a new pair here, its words this message's part (card-turn.ts joins them).
        openedHere.add(o.thread);
        // A second opening in its earlier message no longer drops this message's line (review r5, M1).
        if (c.again.includes(o.thread)) c.again = c.again.filter((t) => t !== o.thread);
        // Its pair left open there: those words stay, the new ones join them (segWords).
        const left = c.segs[prior].taken ? '' : segWords(c.segs[prior]);
        c.segs[prior] = { thread: o.thread, chunks: [], taken: false, ...(left ? { before: left } : {}) };
        c.current = prior;
        return;
      }
      if (prior >= 0) {
        c.broken = true;
        faults.push({ thread: o.thread, error: `${o.thread} was opened twice in one reply, the second time below its decision, merge or close line: the words of that later block went on no card; give them again, above that line` });
        if (!c.again.includes(o.thread)) c.again.push(o.thread);
        return;
      }
      openedHere.add(o.thread);
      c.segs.push({ thread: o.thread, chunks: [], taken: false });
      c.current = c.segs.length - 1;
      return;
    }
    // An end line: the words open now stop here, and its own thread's words, if not taken, are its part.
    flush();
    const inside = c.current >= 0 ? c.segs[c.current].thread : '';
    const took = c.justTook;
    const wasBroken = !!c.broken;
    c.current = -1;
    c.justTook = '';
    delete c.broken;
    parts[n] = '';
    // A tag that never closed is not read: it takes no thread's words.
    const tag = s.closed ? tagOf(s) : '';
    const named = s.closed ? NAMED.exec(tag)?.[1] : undefined;
    if (named === undefined) return;
    // Its own opening right over it opened nothing: read as a line with no opening.
    const bareLine = s.line !== undefined;
    // Written in a later message than a double opening of its thread, it is read (review r5, M1), as below any opening there.
    if (bareLine && !openedHere.has(named)) c.again = c.again.filter((t) => t !== named);
    const again = c.again.indexOf(named);
    if (again >= 0) { c.again.splice(again, 1); dropped.add(n); return; }
    const seg = c.segs.find((x) => x.thread === named && !x.taken);
    const closed = seg ? undefined : c.segs.find((x) => x.thread === named && x.taken);
    const words = lines.slice(from, s.start).map(bare).join('\n').trim();
    // Another thread's words are open, stopped by a line in between: these may still be that thread's.
    const amid = bareLine && c.segs.some((x) => x.thread !== named && !x.taken);
    const had = !!c.had?.includes(named);
    if ((closed || ((bareLine || had) && !seg)) && !amid && !inside && !wasBroken && !openedHere.has(named) && !takenHere.has(named) && words) {
      // Its pair closed in an earlier message, or none was opened: this line's part is the words above it here (F1; card-turn.ts joins them).
      outside.splice(outAt);
      owners.fill(named, from, s.start);
      if (closed) Object.assign(closed, { chunks: [words], taken: true, before: undefined });
      else c.segs.push({ thread: named, chunks: [words], taken: true });
      takenHere.add(named);
      c.justTook = named;
      parts[n] = words;
      return;
    }
    // A merge line standing in its target's open words closes that pair: they are the merged thread's answer
    // there (2026-12-11 QA r13: open the target, words, then only his thread's merge line, as sessions join a
    // follow-up; the words went on no card and his request read "No answer yet").
    // Only a claim, settled later: a line of A that comes after it in the turn closes A's pair instead (B1).
    // A merge line its message does not read as a card (`noClaim`: an unknown attribute, a merge into itself, two lines of
    // one thread) claims nothing: the target's words stay open, so their fault still tells them (review answer-once r2, M1).
    const into = mergeCloses && !seg && !wasBroken && !noClaim.has(n) ? MERGE_INTO.exec(tag)?.[1] : undefined;
    const target = into && inside === into ? c.segs.find((x) => x.thread === into && !x.taken) : undefined;
    if (into && target && !c.claims?.some((x) => x.into === into && x.granted === undefined)) {
      (c.claims ??= []).push({ by: named, into, msg, span: n });
      return;
    }
    if (!seg) {
      // A thread this turn never opened (see the header): told at the turn's end, with where its words went.
      const above = bareLine ? lines.slice(from, s.start).filter((l) => l.trim()).length : undefined;
      // Under its own opening it lost words only when some stand above both.
      const unopened = (!bareLine || !!above) && !c.malformed && (bareLine || !had) && !c.segs.some((x) => x.thread === named) && !NO_WORDS.test(tag) && !c.unopened.some((u) => u.thread === named);
      if (unopened && inside) c.unopened.push({ thread: named, into: inside, inside: true, ...(above ? { above } : {}) });
      else if (unopened && (above || RESULT.test(tag))) c.unopened.push({ thread: named, into: took, inside: false, ...(above ? { above } : {}) });
      return;
    }
    // Its own line: a merge line's claim on these words is void (B1).
    settle(seg.thread, false);
    seg.taken = true;
    takenHere.add(seg.thread);
    c.justTook = seg.thread;
    parts[n] = segWords(seg);
  });
  onText(pos, lines.length);
  flush();
  if (last) {
    // The turn's end: a claim no line of its target voided closes that pair (mergeCloses).
    for (const x of [...(c.claims ?? [])]) if (x.granted === undefined) settle(x.into, true);
    for (const seg of c.segs) {
      if (!seg.taken) faults.push({ thread: seg.thread, error: `the words after <walnut-card open="${seg.thread}"/> have no end line for ${seg.thread} by the end of the turn: they went on no card` });
    }
    for (const u of c.unopened) {
      const into = u.into ? c.segs.find((x) => x.thread === u.into) : undefined;
      // Its line stood in words its thread's own line later took: those were that thread's, nothing lost.
      if (u.inside && into?.taken) continue;
      const went = !u.inside && into ? `went on ${into.thread}'s card` : 'went on no card';
      if (u.above) { faults.push({ thread: u.thread, error: `${u.thread}: the opening line goes above the words, not under them; the ${u.above === 1 ? 'line' : `${u.above} lines`} above it ${went}: give them again between its opening line and its line` }); continue; }
      faults.push({ thread: u.thread, error: `${u.thread} has a line but no opening line <walnut-card open="${u.thread}"/> before its words: the words for it ${went}; give its words again between its opening line and its line` });
    }
  }
  return { parts, dropped, faults, carry: withHad(c, lines, spans), outside: outside.join('\n').trim(), owners };
}
