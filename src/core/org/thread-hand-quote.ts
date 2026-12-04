/**
 * Work handed on with his own words takes the thread those words are on (experiment
 * `threads_hand_quoted`). A node that hands his request to a task quotes him first, as the team's
 * rule asks, and often names no thread: then the handing only listed the task in the plain case
 * (thread-follow.ts linkAwaiting), the thread stayed on the node, and the subject kept two cards,
 * the node's and the one the task already held. Naming `thread` was a prompt rule; this is the
 * server's brake: a hand-off that names no thread but whose text holds a whole message of his,
 * still waiting on one of the caller's threads, hands that thread on exactly as if it had been
 * named (handOffThread's named path, nothing of its own: a move to a task of the team that keeps
 * Threads under the same id, a listing otherwise, a move to another lead's node).
 *
 * "His words": a message on an open thread of the caller's that still waits for its answer
 * (thread-handoff.ts awaitingMessages, the reading the unnamed guess uses), that a person wrote
 * (personsReply: never an agent's reply on a card) and that is no letter's answer. The whole
 * message must be in the handed text, compared in quoteForm (see there), and it must be at least
 * QUOTE_MIN_WIDTH wide; a thread that already lists the target is no hand-off to it.
 *
 * Pure but for the switch.
 */
import { experimentCache } from '../experimental-cache.js';
import { oneLineOf, widthUnits } from '../../lib/thread-latest.js';
import { personsReply } from './thread-answer-facts.js';
import { awaitingMessages } from './thread-handoff.js';
import type { OrgThread, ThreadMessage } from './threads-model.js';

const flag = experimentCache('threads_hand_quoted');
/** The experiment, read from the config now (the hand-off runs in a route). */
export const handQuotedOn = flag.on;

/**
 * A message of his narrower than this never takes a thread (a wide character counts 2: CJK, kana,
 * Hangul, fullwidth forms). 12 leaves out the replies any hand-off text may hold by chance ("ok",
 * "go ahead", "thanks!", "sounds good", a Chinese reply of up to five characters such as "fine, go
 * on"), and keeps his short one-sentence asks: six Chinese characters, or two or three English
 * words. A reply that wide may still match, but only while it is his message waiting on that thread.
 */
export const QUOTE_MIN_WIDTH = 12;

/** Straight, curly, CJK corner and guillemet quote marks, and the backtick: a quote wraps his words in any of them. */
const QUOTE_MARKS = /["'`\u00ab\u00bb\u2018-\u201f\u2039\u203a\u300c-\u300f\u301d-\u301f\uff02\uff07]/gu;
/** Sentence marks at either end of his message: a quote often drops or moves them. */
const EDGE_MARKS = /^[\s.,;:!?\u2026\u3001\u3002\uff0c\uff1b\uff1a\uff01\uff1f]+|[\s.,;:!?\u2026\u3001\u3002\uff0c\uff1b\uff1a\uff01\uff1f]+$/gu;
const WORD_CHAR = /[a-z0-9]/;

/**
 * A text as the quote rule compares it: each line's `>` prefixes off (a Markdown quote, nested
 * too), every quote mark off, runs of white space as one space, trimmed, lower case. Pure.
 */
export function quoteForm(text: string): string {
  const lines = text.split('\n').map((l) => l.replace(/^\s*(?:>\s?)+/u, ''));
  return oneLineOf(lines.join('\n').replace(QUOTE_MARKS, '')).toLowerCase();
}

/** His message as it must appear: its quote form, sentence marks off its two ends. Pure. */
function needleOf(text: string): string {
  return quoteForm(text).replace(EDGE_MARKS, '');
}

/** `needle` stands whole in `hay`: never inside a longer word at an ASCII letter or digit edge. Pure. */
function holdsWhole(hay: string, needle: string): boolean {
  const first = WORD_CHAR.test(needle[0]);
  const last = WORD_CHAR.test(needle[needle.length - 1]);
  for (let i = hay.indexOf(needle); i >= 0; i = hay.indexOf(needle, i + 1)) {
    if (first && i > 0 && WORD_CHAR.test(hay[i - 1])) continue;
    const after = hay[i + needle.length];
    if (last && after !== undefined && WORD_CHAR.test(after)) continue;
    return true;
  }
  return false;
}

/** A message a person wrote on the thread himself: no agent's reply on a card, no letter's answer. Pure. */
export function hisOwnWords(m: Pick<ThreadMessage, 'via' | 'letter' | 'delivery'>): boolean {
  return personsReply(m) && m.via !== 'letter' && !m.letter;
}

/** The message `m` of his is quoted whole in `hay` (a text in quoteForm). Pure. */
export function quotesMessage(hay: string, m: Pick<ThreadMessage, 'text' | 'via' | 'letter' | 'delivery'>): boolean {
  if (!hisOwnWords(m)) return false;
  const needle = needleOf(m.text);
  return widthUnits(needle) >= QUOTE_MIN_WIDTH && holdsWhole(hay, needle);
}

/**
 * The caller's threads whose waiting words of his the handed `text` quotes whole, the one he wrote
 * in last first (awaitingMessages' order). `threads`: every thread of the caller, closed ones too
 * (their answers say when it last spoke). `target`: the task the work goes to; a thread that lists
 * it already is left out. Pure: the lead replays it on real rows.
 */
export function quotedThreads(input: { threads: readonly OrgThread[]; text: string; nowMs: number; target: string }): OrgThread[] {
  const hay = quoteForm(input.text);
  if (widthUnits(hay) < QUOTE_MIN_WIDTH) return [];
  return awaitingMessages(input.threads, input.nowMs)
    .filter(({ thread, messages }) => !(thread.tasks ?? []).includes(input.target) && messages.some((m) => quotesMessage(hay, m)))
    .map(({ thread }) => thread);
}

/** quotedThreads now, with the switch read from the config; none with threads_hand_quoted off. */
export async function quotedNow(threads: readonly OrgThread[], text: string, target: string): Promise<OrgThread[]> {
  return (await handQuotedOn()) ? quotedThreads({ threads, text, nowMs: Date.now(), target }) : [];
}
