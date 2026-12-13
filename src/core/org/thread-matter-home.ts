/**
 * His chat message goes to the matter he is on (experiment `threads_matter_home`; the lead's
 * decision of 2026-12-11, from his words "thread is never just conversation based, it is issue
 * based"). With the switch on, a chat message of his that names no thread is filed on the open
 * thread of the matter he is on, as one more request there (threads_requests numbers it #n), and a
 * new thread is the exception the session marks with one line:
 *
 * 1. `quote`: it quotes the node's words (his `>` block, or a span between matched quote marks, at least
 *    QUOTE_MIN_WIDTH wide) found on exactly one open thread (its summary, its earlier note, the
 *    node's opener, an answer under his messages, or its card's "title: ask" that the web's alert
 *    quote sends). Once he quotes (hasQuote), the quote alone decides: one that fits no thread, two
 *    threads, or a thread waiting on his decision gives no home, and no later rule runs (review
 *    step 2a r1, M1). A chat message is never read as his answer to a decision
 *    (thread-one-matter.ts waitsOnHisDecision).
 * 2. `recent`: sent right after his previous message (threads-model.ts recentConversation, three
 *    minutes), a question too. A question never goes to a thread waiting on his decision that way
 *    (M3); his plain answer there keeps the old path, with no home.
 * 3. `answered`: the node answered a message of his on exactly one thread he sees (justAnswered),
 *    within JUST_ANSWERED_MS, and nothing of his came since: he is answering what he just read.
 *    Never a thread waiting on his decision.
 *
 * Each is filed with the join mark (ThreadMessage.joined 'recent'), so the session's line with a
 * title and apart= takes it out to a card of its own (reply-card-apart.ts), and the status question
 * asks as for any join; only the `recent` home goes to the quick model's subject judge (judgedJoin); `home` says which rule placed it, and goes wherever the join mark goes
 * (threads-model.ts withoutJoin). A question filed so is always his new request there, the node's
 * turn (M3). Its title rule (P4): a new thread is never named by the words he quoted (withoutQuoted,
 * quotedTitle).
 *
 * Pure (the switch is read by the caller, thread-matter-home-switch.ts).
 */
import { widthUnits } from '../../lib/thread-latest.js';
import { QUOTE_MIN_WIDTH, quoteTokens, type QuoteToken } from './thread-quote-tokens.js';
import { hisOwnMessage } from './thread-answer-facts.js';
import { requestsOf } from './thread-requests.js';
import { waitsOnHisDecision } from './thread-one-matter.js';
import { descriptionOf, earlierNoteOf } from './thread-reply-view.js';
import type { OrgThread, ThreadsFile } from './threads-model.js';

/** Which rule placed his message on the matter's thread (ThreadMessage.home). */
export type MatterHome = 'quote' | 'recent' | 'answered';
export const MATTER_HOMES: readonly MatterHome[] = ['quote', 'recent', 'answered'];

/**
 * A join the quick model's subject judge reads (thread-join-check.ts checkJoinedMessage): one the
 * three-minute rule placed, or one with no home (the switch off). The judge reads his earlier
 * messages there, never the node's words he quoted or just got, so a `quote` or `answered` home is
 * never handed to it (review step 2a r2, R1); the session's line with apart= is its way out. Pure.
 */
export const judgedJoin = (home: MatterHome | undefined): boolean => !home || home === 'recent';

/** Within this of the node's newest words on one thread, his next chat message answers them. */
export const JUST_ANSWERED_MS = 2 * 3_600_000;

/** A thread his message may be filed on: open, not moved away, not merged into another. */
const takesHis = (t: OrgThread): boolean => !t.closed && !t.movedTo && !t.mergedInto;

/** A quoted line of his: its `>` prefixes (nested too) start it. */
const QUOTE_LINE = /^\s*>/u;
const QUOTE_PREFIX = /^\s*(?:>\s?)+/u;
/** Markdown marks inside a word: the node writes `**bold**`, the chat he quotes from shows bold. */
const MD_MARKS = /[*_`~]/gu;

/** A text's words as the quote rule reads them, Markdown marks off. Pure. */
function wordsOf(text: string): string[] {
  return quoteTokens(text).flatMap((x) => (x.k === 'w' ? [x.t.replace(MD_MARKS, '')] : [])).filter(Boolean);
}

/**
 * The marks that close a span each opening mark starts: a quote is a span between matched marks
 * (review step 2a r2, R2). Straight and curly double marks pair with one another (a phone types
 * either), corner brackets and guillemets each with their own, and apostrophe-like marks with one
 * another; those open only at a word's start and close only at a word's end (QuoteToken edge), so a
 * plural possessive ("the growers' list") or a lone apostrophe ("'tis") is never a quote.
 */
const DOUBLE_MARKS = '"\u201c\u201d\u201e\u201f\uff02\u301d\u301e\u301f';
const SINGLE_MARKS = "'\u2018\u2019\u201a\u201b";
const CLOSES: Readonly<Record<string, string>> = {
  ...Object.fromEntries([...DOUBLE_MARKS].map((c) => [c, DOUBLE_MARKS])),
  ...Object.fromEntries([...SINGLE_MARKS].map((c) => [c, SINGLE_MARKS])),
  '\u00ab': '\u00bb', '\u00bb': '\u00ab', '\u2039': '\u203a', '\u203a': '\u2039', '\u300c': '\u300d', '\u300e': '\u300f',
};

/**
 * The apostrophe-like mark at `toks[j]` is a plural possessive's, not a closing quote: it ends a word in "s" and a word
 * follows it on the same line ("'cause the growers' list": the opening elision would pair with it). Only for the
 * apostrophe family (`closes` is SINGLE_MARKS); a double mark is never an apostrophe. Pure.
 */
function possessive(toks: readonly QuoteToken[], j: number, closes: string): boolean {
  if (closes !== SINGLE_MARKS) return false;
  const before = toks[j - 1];
  const after = toks[j + 1];
  return before?.k === 'w' && /s$/u.test(before.t) && after?.k === 'w';
}

/** Each span between matched quote marks (CLOSES), as its words; an opening mark nothing closes quotes nothing. Pure. */
function markedSpans(toks: readonly QuoteToken[]): string[][] {
  const spans: string[][] = [];
  // A family of closing marks not found after one opening mark is not found after a later one either: each text is read once.
  const unclosed = new Set<string>();
  for (let i = 0; i < toks.length; i++) {
    const x = toks[i]!;
    if (x.k !== 'q' || x.edge === 'tail') continue;
    const closes = CLOSES[x.c ?? ''];
    if (!closes || unclosed.has(closes)) continue;
    let j = i + 1;
    for (; j < toks.length; j++) { const y = toks[j]!; if (y.k === 'q' && y.edge !== 'head' && closes.includes(y.c ?? '') && !possessive(toks, j, closes)) break; }
    if (j === toks.length) { unclosed.add(closes); continue; }
    spans.push(toks.slice(i + 1, j).flatMap((w) => (w.k === 'w' ? [w.t.replace(MD_MARKS, '')] : [])).filter(Boolean));
    i = j;
  }
  return spans;
}

/** Each span he quotes, as its words: his `>` blocks, then each span between matched quote marks in the rest (markedSpans). Only those QUOTE_MIN_WIDTH wide. Pure. */
export function quotedSpans(text: string): string[][] {
  const spans: string[][] = [];
  const rest: string[] = [];
  let block: string[] | null = null;
  for (const line of text.split('\n')) {
    if (QUOTE_LINE.test(line)) { (block ??= []).push(line.replace(QUOTE_PREFIX, '')); continue; }
    if (block) { spans.push(wordsOf(block.join('\n'))); block = null; }
    rest.push(line);
  }
  if (block) spans.push(wordsOf(block.join('\n')));
  spans.push(...markedSpans(quoteTokens(rest.join('\n'))));
  return spans.filter((s) => s.length && widthUnits(s.join(' ')) >= QUOTE_MIN_WIDTH);
}

/** The node's words on a thread that he may quote. Pure. */
function nodeTexts(t: OrgThread): string[] {
  return [descriptionOf(t), earlierNoteOf(t), t.opener?.text, t.ask ? `${t.title}: ${t.ask}` : undefined, ...t.messages.map((m) => m.answer?.text)]
    .filter((s): s is string => !!s && !!s.trim());
}

/** `needle` stands in `hay` word for word, in a row. Pure. */
function holds(hay: readonly string[], needle: readonly string[]): boolean {
  for (let i = 0; i + needle.length <= hay.length; i++) {
    let j = 0;
    while (j < needle.length && hay[i + j] === needle[j]) j++;
    if (j === needle.length) return true;
  }
  return false;
}

/** The threads among `threads` whose node words hold one of his quoted spans. Pure. */
function quotedIn(threads: readonly OrgThread[], text: string): OrgThread[] {
  const spans = quotedSpans(text);
  if (!spans.length) return [];
  return threads.filter((t) => {
    const hays = nodeTexts(t).map(wordsOf);
    return spans.some((s) => hays.some((h) => holds(h, s)));
  });
}

/** He quotes words (quotedSpans): the quote alone decides his message's home then (M1). Pure. */
export function hasQuote(text: string): boolean {
  return quotedSpans(text).length > 0;
}

/** 1: the one open thread whose node words he quotes, not one waiting on his decision. Two or more: none. Pure. */
export function quotedHome(file: Pick<ThreadsFile, 'threads'>, text: string): OrgThread | undefined {
  const fits = quotedIn(file.threads.filter(takesHis), text);
  return fits.length === 1 && !waitsOnHisDecision(fits[0]!) ? fits[0] : undefined;
}

/** A thread he sees in his list: open, not moved or merged away, not snoozed, not folded out of his sight under another. */
function inHisList(t: OrgThread, now: number): boolean {
  return takesHis(t) && !t.foldedUnder && !(t.snoozed && Date.parse(t.snoozed.until) > now);
}

/** A reply that answers: the result or news, never holding words, a decision or the node's own first post. */
const ANSWERS: ReadonlySet<string> = new Set(['answer', 'update']);

/**
 * When the node answered a request of his on `t` (thread-requests.ts requestsOf: the replies under
 * his request, numbered or read from the thread as it was before numbers). A reply another session
 * wrote than the one his request went to is not its answer (a hand-off, another session's summary).
 */
function answerTimes(t: OrgThread): number[] {
  const mine = new Map(t.messages.filter((m) => hisOwnMessage(m)).map((m) => [m.id, m] as const));
  return requestsOf(t).flatMap((r) => {
    const head = r.from === 'person' ? r.messageIds.map((id) => mine.get(id)).find(Boolean) : undefined;
    if (!head) return [];
    return r.replies.filter((x) => ANSWERS.has(x.kind) && x.from !== 'opener' && x.from !== 'ask' && !(head.sid && x.sid && x.sid !== head.sid));
  }).map((x) => Date.parse(x.at)).filter(Number.isFinite);
}

/**
 * 3: the one thread in his list (inHisList) where the node answered a message of his since his
 * newest message, within JUST_ANSWERED_MS, not waiting on his decision (review step 2a r1, M4: a
 * summary written in a cron or hand-off turn, or a thread out of his sight, takes nothing). Pure.
 */
export function justAnswered(file: Pick<ThreadsFile, 'threads'>, at: string, within = JUST_ANSWERED_MS): OrgThread | undefined {
  const now = Date.parse(at);
  if (!Number.isFinite(now)) return undefined;
  let his = -Infinity;
  for (const t of file.threads) for (const m of t.messages) {
    const ms = Date.parse(m.at);
    if (hisOwnMessage(m) && Number.isFinite(ms) && ms > his) his = ms;
  }
  const written = file.threads.filter((t) => inHisList(t, now) && answerTimes(t).some((w) => w > his && w <= now + 60_000 && now - w <= within));
  const t = written.length === 1 ? written[0]! : undefined;
  return t && !waitsOnHisDecision(t) ? t : undefined;
}

/**
 * His text with what he quoted taken off (P4): his `>` lines, and a span in quote marks at its
 * start. The same string when it quotes nothing that way. Pure.
 */
export function withoutQuoted(text: string): string {
  const lines = text.split('\n');
  const own = lines.filter((l) => !QUOTE_LINE.test(l)).join('\n');
  const lead = /^\s*["\u201c\u300c\u300e\u00ab]([^"\u201d\u300d\u300f\u00bb]*)["\u201d\u300d\u300f\u00bb][\s:,.\-\u2014]*/u.exec(own);
  // Only a span as wide as a quote (QUOTE_MIN_WIDTH): a name in quote marks ("Brandywine" seeds) is his own words (review r1, m4).
  const out = lead && widthUnits(lead[1]!.trim()) >= QUOTE_MIN_WIDTH ? own.slice(lead[0].length) : own;
  return out === text ? text : out;
}

/** A message of nothing but a quote of the node's words on a thread: "Re: <that thread's title>" (the newest such thread, closed ones too). Pure. */
export function quotedTitle(file: Pick<ThreadsFile, 'threads'>, text: string): string | undefined {
  if (withoutQuoted(text).trim()) return undefined;
  const fits = quotedIn(file.threads.filter((t) => !t.mergedInto), text);
  const t = fits.sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''))[0];
  return t ? `Re: ${t.title}`.slice(0, 80) : undefined;
}

/** What the note on his message says of why it went there (thread-capture.ts threadHintText). */
export const HOME_WHY: Record<MatterHome, string> = {
  quote: 'it quotes your words there',
  recent: 'it came right after his last message there',
  answered: 'it came right after your answer there',
};
