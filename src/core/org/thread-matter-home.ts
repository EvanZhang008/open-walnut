/**
 * His chat message goes to the matter he is on (experiment `threads_matter_home`; the lead's
 * decision of 2026-12-11, from his words "thread is never just conversation based, it is issue
 * based"). With the switch on, a chat message of his that names no thread is filed on the open
 * thread of the matter he is on, as one more request there (threads_requests numbers it #n), and a
 * new thread is the exception the session marks with one line:
 *
 * 1. `quote`: it quotes the node's words (his `>` block, or a span between quote marks, at least
 *    QUOTE_MIN_WIDTH wide) found on exactly one open thread (its summary, its earlier note, the
 *    node's opener, an answer under his messages, or its card's "title: ask" that the web's alert
 *    quote sends). A thread waiting on his decision never takes it: a chat message is never read as
 *    his answer to a decision (thread-one-matter.ts waitsOnHisDecision).
 * 2. `recent`: sent right after his previous message (threads-model.ts recentConversation, three
 *    minutes), a question too; the old rule kept as it was.
 * 3. `answered`: the node's newest words since his last message are on exactly one open thread,
 *    within JUST_ANSWERED_MS, and nothing of his came since: he is answering what he just read.
 *    Never a thread waiting on his decision.
 *
 * Each is filed with the join mark (ThreadMessage.joined 'recent'), so the session's line with a
 * title and apart= takes it out to a card of its own (reply-card-apart.ts), and the status question
 * asks as for any join; `home` says which rule placed it. Its title rule (P4): a new thread is never
 * named by the words he quoted (withoutQuoted, quotedTitle).
 *
 * Pure (the switch is read by the caller, thread-matter-home-switch.ts).
 */
import { widthUnits } from '../../lib/thread-latest.js';
import { QUOTE_MIN_WIDTH, quoteTokens } from './thread-quote-tokens.js';
import { hisOwnMessage } from './thread-answer-facts.js';
import { waitsOnHisDecision } from './thread-one-matter.js';
import { descriptionOf, earlierNoteOf } from './thread-reply-view.js';
import type { OrgThread, ThreadsFile } from './threads-model.js';

/** Which rule placed his message on the matter's thread (ThreadMessage.home). */
export type MatterHome = 'quote' | 'recent' | 'answered';
export const MATTER_HOMES: readonly MatterHome[] = ['quote', 'recent', 'answered'];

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

/** Each span he quotes, as its words: his `>` blocks, then each span between two quote marks in the rest. Only those QUOTE_MIN_WIDTH wide. Pure. */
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
  // Between a quote mark and the next one: a pair at a time.
  let open: string[] | null = null;
  for (const x of quoteTokens(rest.join('\n'))) {
    if (x.k === 'q') { if (open) { spans.push(open.map((w) => w.replace(MD_MARKS, '')).filter(Boolean)); open = null; } else open = []; continue; }
    if (x.k === 'w' && open) open.push(x.t);
  }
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

/** 1: the one open thread whose node words he quotes, not one waiting on his decision. Two or more: none. Pure. */
export function quotedHome(file: Pick<ThreadsFile, 'threads'>, text: string): OrgThread | undefined {
  const fits = quotedIn(file.threads.filter(takesHis), text);
  return fits.length === 1 && !waitsOnHisDecision(fits[0]!) ? fits[0] : undefined;
}

/** When the node last wrote on `t` for him: its opener, its summary, an answer under his words. */
function nodeWordTimes(t: OrgThread): number[] {
  return [t.opener?.at, t.replyAt, ...t.messages.map((m) => m.answer?.at)]
    .map((w) => (w ? Date.parse(w) : NaN)).filter(Number.isFinite);
}

/** 3: the one thread the node wrote on since his newest message here, within JUST_ANSWERED_MS, open and not waiting on his decision. Pure. */
export function justAnswered(file: Pick<ThreadsFile, 'threads'>, at: string, within = JUST_ANSWERED_MS): OrgThread | undefined {
  const now = Date.parse(at);
  if (!Number.isFinite(now)) return undefined;
  let his = -Infinity;
  for (const t of file.threads) for (const m of t.messages) {
    const ms = Date.parse(m.at);
    if (hisOwnMessage(m) && Number.isFinite(ms) && ms > his) his = ms;
  }
  const written = file.threads.filter((t) => nodeWordTimes(t).some((w) => w > his && w <= now + 60_000 && now - w <= within));
  const t = written.length === 1 ? written[0]! : undefined;
  return t && takesHis(t) && !waitsOnHisDecision(t) ? t : undefined;
}

/**
 * His text with what he quoted taken off (P4): his `>` lines, and a span in quote marks at its
 * start. The same string when it quotes nothing that way. Pure.
 */
export function withoutQuoted(text: string): string {
  const lines = text.split('\n');
  const own = lines.filter((l) => !QUOTE_LINE.test(l)).join('\n');
  const lead = /^\s*["\u201c\u300c\u300e\u00ab][^"\u201d\u300d\u300f\u00bb]*["\u201d\u300d\u300f\u00bb][\s:,.\-\u2014]*/u.exec(own);
  const out = lead ? own.slice(lead[0].length) : own;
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
