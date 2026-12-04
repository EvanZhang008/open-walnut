/**
 * Work handed on with his own words takes the thread those words are on (experiment
 * `threads_hand_quoted`). A node that hands his request to a task quotes him first, as the team's
 * rule asks, and often names no thread: then the handing only listed the task in the plain case
 * (thread-follow.ts linkAwaiting), the thread stayed on the node, and the subject kept two cards,
 * the node's and the one the task already held. Naming `thread` was a prompt rule; this is the
 * server's brake: a hand-off that names no thread but QUOTES a whole message of his, still waiting
 * on one of the caller's threads, hands that thread on as if it had been named
 * (handOffThread's named path, nothing of its own).
 *
 * "His words": a message on an open thread of the caller's that still waits for its answer
 * (thread-handoff.ts awaitingMessages, the reading the unnamed guess uses), that a person wrote
 * (personsReply: never an agent's reply on a card) and that is no letter's answer. It counts only
 * where the handed text quotes it (standsQuoted): the whole message, at least QUOTE_MIN_WIDTH wide,
 * with a quote mark at both ends or on its own line or lines, never inside a fenced code block. A
 * thread that already lists the target is no hand-off to it.
 *
 * Pure but for the switch.
 */
import { experimentCache } from '../experimental-cache.js';
import { widthUnits } from '../../lib/thread-latest.js';
import { personsReply } from './thread-answer-facts.js';
import { awaitingMessages } from './thread-handoff.js';
import type { OrgThread, ThreadMessage } from './threads-model.js';

const flag = experimentCache('threads_hand_quoted');
/** The experiment, read from the config now (the hand-off runs in a route). */
export const handQuotedOn = flag.on;

/**
 * A message of his narrower than this never takes a thread (a wide character counts 2: CJK, kana,
 * Hangul, fullwidth forms). 12 leaves out the replies a hand-off may quote in passing ("ok",
 * "go ahead", "thanks!", "sounds good", a Chinese reply of up to five characters such as "fine, go
 * on"), and keeps his short one-sentence asks: six Chinese characters, or two or three English words.
 */
export const QUOTE_MIN_WIDTH = 12;

/**
 * One piece of a text as the quote rule reads it: a word (lower case, sentence marks off its two
 * ends), a quote mark, or a line edge.
 */
export type QuoteToken = { k: 'w'; t: string } | { k: 'q' } | { k: 'l' };

/** Quote marks that split a text wherever they stand: double, CJK corner, guillemet and fullwidth marks. */
const SPLIT_QUOTES = /(["\u201c\u201d\u201e\u201f\u00ab\u00bb\u300c-\u300f\u301d-\u301f\uff02])/u;
/** Quote marks that are also apostrophes ("don't"): a quote only at a word's two ends. */
const EDGE_QUOTE = /^['\u2018\u2019\u201a\u201b\u2039\u203a]$/u;
const MARK = /^[.,;:!?\u2026\u3001\u3002\uff0c\uff1b\uff1a\uff01\uff1f]$/u;
/** A fenced code block's fence line (Markdown): what stands inside is pasted text, never a quote. */
const FENCE = /^\s*(?:```|~~~)/u;
/** A line's own lead-in: Markdown quote prefixes (nested too), then one list marker. */
const LINE_LEAD = /^\s*(?:>\s?)*\s*(?:[-*+]\s+|\d+[.)]\s+)?/u;

/** One run of text between white space and split marks: its edge quotes and the word between them. */
function piece(raw: string, out: QuoteToken[]): void {
  const chars = [...raw];
  let a = 0;
  let b = chars.length;
  const head: QuoteToken[] = [];
  const tail: QuoteToken[] = [];
  for (;;) {
    while (a < b && MARK.test(chars[a])) a++;
    if (a < b && EDGE_QUOTE.test(chars[a])) { head.push({ k: 'q' }); a++; continue; }
    break;
  }
  for (;;) {
    while (b > a && MARK.test(chars[b - 1])) b--;
    if (b > a && EDGE_QUOTE.test(chars[b - 1])) { tail.unshift({ k: 'q' }); b--; continue; }
    break;
  }
  out.push(...head);
  if (b > a) out.push({ k: 'w', t: chars.slice(a, b).join('').toLowerCase() });
  out.push(...tail);
}

/**
 * A text as the quote rule reads it: words, quote marks and line edges, from the first line edge to
 * the last. Each line's `>` prefixes and list marker are off, and a fenced code block is one line
 * edge. Pure.
 */
export function quoteTokens(text: string): QuoteToken[] {
  const out: QuoteToken[] = [{ k: 'l' }];
  let fenced = false;
  for (const line of text.split('\n')) {
    if (FENCE.test(line)) { fenced = !fenced; continue; }
    if (fenced) continue;
    for (const run of line.replace(LINE_LEAD, '').split(/\s+/u)) {
      for (const part of run.split(SPLIT_QUOTES)) {
        if (!part) continue;
        if (SPLIT_QUOTES.test(part)) out.push({ k: 'q' });
        else piece(part, out);
      }
    }
    if (out[out.length - 1].k !== 'l') out.push({ k: 'l' });
  }
  if (out[out.length - 1].k !== 'l') out.push({ k: 'l' });
  return out;
}

/** His message as it must appear: its words and inner quote marks, with no line edges and no quote marks at its two ends. Pure. */
function needleOf(text: string): QuoteToken[] {
  const n = quoteTokens(text).filter((x) => x.k !== 'l');
  while (n.length && n[0].k === 'q') n.shift();
  while (n.length && n[n.length - 1].k === 'q') n.pop();
  return n;
}

const same = (a: QuoteToken, b: QuoteToken): boolean => a.k === b.k && (a.k !== 'w' || a.t === (b as { t: string }).t);
const edgeOf = (x: QuoteToken | undefined): 'q' | 'l' | null => (!x || x.k === 'l' ? 'l' : x.k === 'q' ? 'q' : null);

/**
 * `needle` stands quoted in `hay`: all of it, in order (a line edge inside is the quote wrapping),
 * with a quote mark right before and right after it, or a line edge on both sides. Pure.
 */
function standsQuoted(hay: readonly QuoteToken[], needle: readonly QuoteToken[]): boolean {
  if (!needle.length) return false;
  for (let i = 0; i < hay.length; i++) {
    if (!same(hay[i], needle[0])) continue;
    let k = i;
    let j = 0;
    let last = i;
    while (j < needle.length && k < hay.length) {
      if (hay[k].k === 'l' && j > 0) { k++; continue; }
      if (!same(hay[k], needle[j])) break;
      last = k;
      j++;
      k++;
    }
    if (j < needle.length) continue;
    const before = edgeOf(hay[i - 1]);
    if (before && before === edgeOf(hay[last + 1])) return true;
  }
  return false;
}

/** A message a person wrote on the thread himself: no agent's reply on a card, no letter's answer. Pure. */
export function hisOwnWords(m: Pick<ThreadMessage, 'via' | 'letter' | 'delivery'>): boolean {
  return personsReply(m) && m.via !== 'letter' && !m.letter;
}

/** The message `m` of his stands quoted in `hay` (the handed text's quoteTokens). Pure. */
export function quotesMessage(hay: readonly QuoteToken[], m: Pick<ThreadMessage, 'text' | 'via' | 'letter' | 'delivery'>): boolean {
  if (!hisOwnWords(m)) return false;
  const needle = needleOf(m.text);
  const words = needle.filter((x): x is { k: 'w'; t: string } => x.k === 'w').map((x) => x.t).join(' ');
  return widthUnits(words) >= QUOTE_MIN_WIDTH && standsQuoted(hay, needle);
}

/**
 * The caller's threads whose waiting words of his the handed `text` quotes, the one he wrote in last
 * first (awaitingMessages' order). `threads`: every thread of the caller, closed ones too (their
 * answers say when it last spoke). `target`: the task the work goes to; a thread that lists it
 * already is left out. Pure: the lead replays it on real rows.
 */
export function quotedThreads(input: { threads: readonly OrgThread[]; text: string; nowMs: number; target: string }): OrgThread[] {
  const hay = quoteTokens(input.text);
  return awaitingMessages(input.threads, input.nowMs)
    .filter(({ thread, messages }) => !(thread.tasks ?? []).includes(input.target) && messages.some((m) => quotesMessage(hay, m)))
    .map(({ thread }) => thread);
}

/** quotedThreads now, with the switch read from the config; none with threads_hand_quoted off. */
export async function quotedNow(threads: readonly OrgThread[], text: string, target: string): Promise<OrgThread[]> {
  return (await handQuotedOn()) ? quotedThreads({ threads, text, nowMs: Date.now(), target }) : [];
}
