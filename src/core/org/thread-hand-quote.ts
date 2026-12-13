/**
 * Work handed on with his own words takes the thread those words are on (experiment
 * `threads_hand_quoted`). A node that hands his request to a task quotes him first, as the team's
 * rule asks, and often names no thread: then the handing only listed the task in the plain case
 * (thread-handoff-run.ts linkAwaiting), the thread stayed on the node, and the subject kept two cards,
 * the node's and the one the task already held. Naming `thread` was a prompt rule; this is the
 * server's brake: a hand-off that names no thread but QUOTES a whole message of his, still waiting
 * on one of the caller's threads, lists the task on that thread at the send and marks it
 * (OrgThread.handQuoted); after the caller's turn, once its own reply's lines (or, with none for
 * the thread, the turn's answered check) are written, the thread is handed on as if it had been
 * named (thread-handoff-run.ts handOne, the named path) when the turn left it to the task (quoteSettleDecision), and stays listed otherwise
 * (thread-hand-quote-settle.ts). Nothing moves before the caller's own reply is read: a lead that
 * answers him itself and quotes him to a helper keeps its answer, and words sent to two tasks list both.
 *
 * "His words": a message on an open thread of the caller's that still waits for its answer
 * (thread-handoff.ts awaitingMessages, the reading the unnamed guess uses, which leaves out a
 * letter's answer) and that he wrote himself (thread-answer-facts.ts hisOwnMessage: never an
 * agent's reply on a card, never a session's filing of his words). It counts only
 * where the handed text quotes it (standsQuoted): the whole message, at least QUOTE_MIN_WIDTH wide,
 * with a quote mark at both ends or on its own line or lines, never inside a fenced code block. A
 * thread that already lists the target is no hand-off to it.
 *
 * Pure but for the switch.
 */
import { experimentCache } from '../experimental-cache.js';
import { widthUnits } from '../../lib/thread-latest.js';
import { hisOwnMessage, isInterim } from './thread-answer-facts.js';
import { awaitingMessages } from './thread-handoff.js';
import { eachQuestionOn } from './thread-question.js';
import { matterHomeOn } from './thread-matter-home-switch.js';
import type { HandQuoteMark, OrgThread, ThreadMessage } from './threads-model.js';

const flag = experimentCache('threads_hand_quoted');
/**
 * The experiment, read from the config now (the hand-off runs in a route): in effect only with
 * threads_each_question or threads_matter_home on too (its unit is his waiting message, whichever
 * thread holds it). Its answered check (thread-answered-check.ts) is what keeps a thread
 * whose sender answered him in plain words with no card line; without it such a thread would move.
 */
export async function handQuotedOn(): Promise<boolean> {
  return (await flag.on()) && ((await eachQuestionOn()) || (await matterHomeOn()));
}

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

/** The message `m` of his stands quoted in `hay` (the handed text's quoteTokens). Pure. */
export function quotesMessage(hay: readonly QuoteToken[], m: Pick<ThreadMessage, 'text' | 'via' | 'delivery'>): boolean {
  // His own words only (one reading with thread-report-ask.ts); a letter's answer never waits here (awaitingMessages).
  if (!hisOwnMessage(m)) return false;
  const needle = needleOf(m.text);
  const words = needle.filter((x): x is { k: 'w'; t: string } => x.k === 'w').map((x) => x.t).join(' ');
  return widthUnits(words) >= QUOTE_MIN_WIDTH && standsQuoted(hay, needle);
}

/** A thread the handed text quotes his waiting words from, with those messages' ids. */
export interface QuoteMatch { thread: OrgThread; messages: string[] }

/**
 * The caller's threads whose waiting words of his the handed `text` quotes, the one he wrote in last
 * first (awaitingMessages' order), each with the messages quoted. `threads`: every thread of the
 * caller, closed ones too (their answers say when it last spoke). `target`: the task the work goes
 * to; a thread that lists it already is left out. Pure: the lead replays it on real rows.
 */
export function quotedMatches(input: { threads: readonly OrgThread[]; text: string; nowMs: number; target: string }): QuoteMatch[] {
  const hay = quoteTokens(input.text);
  return awaitingMessages(input.threads, input.nowMs)
    .filter(({ thread }) => !(thread.tasks ?? []).includes(input.target))
    .map(({ thread, messages }) => ({ thread, messages: messages.filter((m) => quotesMessage(hay, m)).map((m) => m.id) }))
    .filter((x) => x.messages.length);
}

/** quotedMatches' threads alone. Pure. */
export function quotedThreads(input: { threads: readonly OrgThread[]; text: string; nowMs: number; target: string }): OrgThread[] {
  return quotedMatches(input).map((x) => x.thread);
}

/** quotedMatches now, with the switch read from the config; none with threads_hand_quoted off. */
export async function quotedNow(threads: readonly OrgThread[], text: string, target: string): Promise<QuoteMatch[]> {
  return (await handQuotedOn()) ? quotedMatches({ threads, text, nowMs: Date.now(), target }) : [];
}

/** Why a thread listed by quote stays on the caller at its turn end. */
/** `unjudged`: the settle's own (thread-hand-quote-settle.ts): no verdict of the answered check, no move. */
export type QuoteStay = 'gone' | 'answered' | 'asks' | 'several' | 'unjudged';
export type QuoteSettle = { move: true; task: string } | { move: false; stay: QuoteStay };

/**
 * Pure: at the caller's turn end, does a thread its hand-offs listed by quote (`marks`) go with the
 * work, as if named, to the one task they listed? Only when it is still open on the caller, the
 * turn gave it no result or ask of its own (not answered, done or needs; no answer the answered
 * check judged under a message the hand-offs quoted: a holding line, working, waiting, pending, or
 * plain holding words with no line), and
 * exactly one task was listed by quote for it (two: the caller combines their answers). `t`: the
 * thread after the turn's own lines and its answered check were written.
 */
export function quoteSettleDecision(t: OrgThread | undefined, marks: readonly HandQuoteMark[]): QuoteSettle {
  const stay = (why: QuoteStay): QuoteSettle => ({ move: false, stay: why });
  if (!t || t.closed || t.movedTo) return stay('gone');
  if (t.state === 'needs') return stay('asks');
  if (t.state === 'answered' || t.doneAt) return stay('answered');
  const quoted = new Set(marks.flatMap((m) => m.messages));
  // The answered check's own answer (`judged`): it read the sender's plain words as his answer. The chat's
  // read of any reply under his message is no verdict (holding words are filed there too).
  if (t.messages.some((m) => quoted.has(m.id) && m.answer?.judged && !isInterim(m))) return stay('answered');
  const tasks = [...new Set(marks.map((m) => m.task))];
  return tasks.length === 1 ? { move: true, task: tasks[0] } : stay('several');
}
