/**
 * The takeaway a side question keeps once it is archived: the end of the answer itself, never
 * one a model wrote about it. One rule for the page and the server (thread-takeaway.ts), which
 * fills it in when the page archived the question before its answer ended.
 */
import { withoutCredentials } from '../credential-text.js';

/** What an answer to a side question stands in (ask-thread.ts): never words of it. */
const ANSWER_TAG = /<\/?walnut-ask-answer\b[^<>]*>/gi;
const FALLBACK_TAKEAWAY_MAX = 160;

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

function lastParagraph(markdown: string): string {
  const noFences = markdown.replace(/```[\s\S]*?(```|$)/g, '\n\n').replace(ANSWER_TAG, '');
  const paras = noFences.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean)
    .filter((p) => !p.split('\n').every((l) => /^\s*\|/.test(l)));
  return paras.length ? stripMarkdown(paras[paras.length - 1]) : '';
}

/** The last paragraph of the last answer, cut to a line. */
export function fallbackTakeaway(lastAnswerMarkdown: string | undefined): string {
  // A code or a password never becomes the takeaway (credential-text.ts).
  const para = lastParagraph(withoutCredentials(lastAnswerMarkdown ?? ''));
  return para.length > FALLBACK_TAKEAWAY_MAX ? clipAtWord(para, FALLBACK_TAKEAWAY_MAX - 1) : para;
}
