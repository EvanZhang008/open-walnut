/**
 * The takeaway a side question keeps once it is archived: a sentence of the answer itself, never
 * one a model wrote about it. One rule for the page and the server (thread-takeaway.ts), which
 * fills it in when the page archived the question before its answer ended.
 */
import { withoutCredentials } from '../credential-text.js';

/** Sentences that open with these are skipped. */
const TAKEAWAY_PREAMBLE_PATTERNS: readonly RegExp[] = [
  /^(good|great) question/i,
  /^short answer/i,
  /^sure[,.]/i,
  /^I'll /i,
  /^Let me /i,
  /^OK[,.]/i,
];
/** What an answer to a side question stands in (ask-thread.ts): never words of it. */
const ANSWER_TAG = /<\/?walnut-ask-answer\b[^<>]*>/gi;
const FALLBACK_TAKEAWAY_MAX = 160;
const CJK = /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/g;

/** Cut at a word boundary to `max` chars plus `…`; hard cut when the line has
 *  no usable space (CJK text). */
export function clipAtWord(line: string, max: number): string {
  if (line.length <= max) return line;
  const cut = line.slice(0, max);
  const space = cut.lastIndexOf(' ');
  const body = space >= Math.floor(max / 3) ? cut.slice(0, space) : cut;
  return `${body.replace(/[\s,;:.]+$/, '')}…`;
}

function stripMarkdown(text: string): string {
  return text
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+[.)])\s+/gm, '')
    .replace(/[*_`~]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function wordCount(sentence: string): number {
  const words = sentence.split(/\s+/).filter(Boolean).length;
  const cjk = (sentence.match(CJK) ?? []).length;
  return Math.max(words, Math.floor(cjk / 2));
}

function sentencesOf(paragraph: string): string[] {
  return (paragraph.match(/[^.!?\u3002\uff01\uff1f]+[.!?\u3002\uff01\uff1f]*/g) ?? [])
    .map((s) => s.trim())
    .filter(Boolean);
}

function lastParagraph(markdown: string): string {
  const noFences = markdown.replace(/```[\s\S]*?(```|$)/g, '\n\n').replace(ANSWER_TAG, '');
  const paras = noFences.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean)
    .filter((p) => !p.split('\n').every((l) => /^\s*\|/.test(l)));
  return paras.length ? stripMarkdown(paras[paras.length - 1]) : '';
}

/** First sentence of the last paragraph of the last answer, skipping short and
 *  preamble sentences; the paragraph's first sentence as-is when all are skipped. */
export function fallbackTakeaway(lastAnswerMarkdown: string | undefined): string {
  // A code or a password never becomes the takeaway (credential-text.ts).
  const para = lastParagraph(withoutCredentials(lastAnswerMarkdown ?? ''));
  if (!para) return '';
  const sentences = sentencesOf(para);
  if (sentences.length === 0) return '';
  const pick = sentences.find((s) => wordCount(s) >= 6 && !TAKEAWAY_PREAMBLE_PATTERNS.some((re) => re.test(s)))
    ?? sentences[0];
  return pick.length > FALLBACK_TAKEAWAY_MAX ? clipAtWord(pick, FALLBACK_TAKEAWAY_MAX - 1) : pick;
}
