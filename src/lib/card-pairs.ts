/**
 * Which words of a reply belong to which thread when the reply holds opening lines
 * (`<walnut-card open="th-..."/>`, lib/card-tag.ts; experiment threads_card_stream): the one rule
 * the server's reader (readCardTags `part`) and the live card in the browser (cardStreamParts) go
 * through, so the words a card shows while they are written are the words it keeps.
 *
 * Within one message, span by span (card-tag.ts cardSpans):
 *  - an opening starts a pair for its thread;
 *  - the next end line of that thread, with no other opening between, closes it: its part is
 *    exactly the lines between the two, trimmed;
 *  - every other end line takes no words (text outside every pair is no card's).
 * The faults, each putting the words it bounds on no card, told once (CardFault):
 *  - an opening with no end line by the message's end;
 *  - an end line of another thread than the open one (the opening is spent; that line takes none);
 *  - a second opening before the first closed (the second starts its pair);
 *  - one thread opened twice (the second pair, its end line too, is not read, so the first stays
 *    the card: two end lines naming one thread would drop both);
 *  - an opening that names no thread id, or carries other attributes.
 * Pure, no imports but types: card-tag.ts imports this.
 */
import type { CardFault, CardSpan } from './card-tag.js';

const THREAD_ID = /^th-[0-9a-f]{6,32}$/u;
const OPEN_ATTR = /\sopen="([^"]*)"/u;
const HAS_THREAD = /\sthread="/u;
const ALONE = /^<walnut-card\s+open="[^"]*"\s*\/>$/u;
const NAMED = /\sthread="([^"]*)"/u;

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

/** A pair read: its thread, its words' lines [from, to), the end span that closed it (-1: still open). */
export interface Pair { thread: string; from: number; to: number; end: number }

export interface Pairs {
  /** Each end span's words ('' for none), by span index; undefined for an opening. */
  parts: Array<string | undefined>;
  /** End spans that are not read: each closes a second pair of a thread already carded. */
  dropped: Set<number>;
  /** The pairs that closed, in order. */
  closed: Pair[];
  /** The pair still open at the text's end, unless it is a second one of its thread. */
  open: Pair | null;
  faults: CardFault[];
}

const bare = (l: string) => l.replace(/\r$/u, '');
const textOf = (lines: readonly string[], from: number, to: number) => lines.slice(from, to).map(bare).join('\n').trim();

/**
 * The pairs of these lines. `spans`: every card tag (cardSpans); `opening`: each span read with
 * openingOf (null for an end line or a tag that is not closed); `tagOf`: a span's whole text. Pure.
 */
export function cardPairs(lines: readonly string[], spans: readonly CardSpan[], opening: readonly Opening[], tagOf: (s: CardSpan) => string): Pairs {
  const parts: Array<string | undefined> = [];
  const dropped = new Set<number>();
  const closed: Pair[] = [];
  const faults: CardFault[] = [];
  const opened = new Set<string>();
  let open: (Pair & { again: boolean }) | null = null;
  spans.forEach((s, n) => {
    const o = opening[n];
    if (o) {
      parts[n] = undefined;
      if ('fault' in o) { faults.push(o.fault); return; }
      if (open) faults.push({ thread: open.thread, error: `the words after <walnut-card open="${open.thread}"/> have no end line before <walnut-card open="${o.thread}"/>: they went on no card` });
      const again = opened.has(o.thread);
      if (again) faults.push({ thread: o.thread, error: `${o.thread} was opened twice in one reply: only its first words and line were read; give each thread one opening and one line` });
      opened.add(o.thread);
      open = { thread: o.thread, from: s.end + 1, to: s.end + 1, end: -1, again };
      return;
    }
    parts[n] = '';
    if (!open) return;
    const named = NAMED.exec(tagOf(s))?.[1];
    const cur: Pair & { again: boolean } = open;
    open = null;
    if (named !== cur.thread) {
      faults.push({ thread: cur.thread, error: `the words after <walnut-card open="${cur.thread}"/> end with the line of ${named ?? 'no thread'}, not its own: they went on no card` });
      return;
    }
    if (cur.again) { dropped.add(n); return; }
    parts[n] = textOf(lines, cur.from, s.start);
    closed.push({ thread: cur.thread, from: cur.from, to: s.start, end: n });
  });
  const last = open as (Pair & { again: boolean }) | null;
  if (last) faults.push({ thread: last.thread, error: `the words after <walnut-card open="${last.thread}"/> have no end line for ${last.thread} by the end of the message: they went on no card` });
  return { parts, dropped, closed, open: last && !last.again ? { thread: last.thread, from: last.from, to: lines.length, end: -1 } : null, faults };
}
