/**
 * The one rule a title a MODEL wrote must pass before Walnut writes it onto a task, a session,
 * a conversation question, a side thread, a chat conversation or a fork group.
 *
 * The person's own words name a task first (quick-start.ts); a model may only refine that, and
 * only with a title. A plain-text answer can also be a reply, a refusal, the question echoed back
 * or an error line, in any language, so the prompt asks for the title in a tag (TITLE_TAG_ASK) and
 * only what the model put there is read: anything else it says is no title, and the current one
 * stays. A titler whose answer is a field already (the CLI's own, a JSON answer) needs no tag.
 *
 * What the tag or field holds is refused only for what Walnut itself can tell:
 *   - Claude Code's own error text (isCliErrorText),
 *   - Walnut's `Session: ...` placeholder,
 *   - nothing but a code or a password (credential-text.ts). One named inside a title is masked
 *     there, so a title that passes never carries one.
 *
 * tests/core/title-answer-paths-guard.test.ts lists every source file that writes a model's
 * title and fails on one that does not call this rule.
 */

import { isCliErrorText } from './sessions/cli-error-reply.js';
import { maskCredentials, onlyCredentials } from './credential-text.js';

/** How every plain-text title prompt asks for its answer. The tag is empty here, so a model that
 *  echoes the prompt has given no title. */
export const TITLE_TAG_ASK = 'Reply with ONLY the title inside <title></title>';

/** What the model put in the title tag; '' when it wrote none. */
export function taggedTitle(answer: string): string {
  for (const m of answer.matchAll(/<title>([\s\S]*?)<\/title>/gi)) {
    const title = m[1]!.trim();
    if (title) return title;
  }
  return '';
}

/** Why a cleaned candidate is no title, or null when it is one. */
export function titleRefusal(candidate: string): string | null {
  const text = candidate.trim();
  if (text.length < 2) return 'empty';
  if (onlyCredentials(text)) return 'credential';
  if (isCliErrorText(text)) return 'cli_error';
  if (/^session:\s/i.test(text)) return 'placeholder';
  return null;
}

/** `candidate` when it passes the rule, any code or password in it masked; else null (the caller keeps the title it has). */
export function screenTitle(candidate: string | null | undefined): string | null {
  if (!candidate) return null;
  return titleRefusal(candidate) ? null : maskCredentials(candidate);
}

/**
 * A title a model gave, cleaned and screened: the first non-empty line, quote, markdown and
 * label wrappers off, whitespace collapsed, capped at 200. Null for anything that is no title.
 */
export function cleanTitle(title: string): string | null {
  const firstLine = title.split('\n').map((l) => l.trim()).find(Boolean) ?? '';
  const cleaned = firstLine
    // Wrappers come off FIRST: a model that answers `**Title: X**` hides the label
    // behind the bold markers, so a label-first pass leaves "Title:" in the title.
    .replace(/^[#>*`_\s]+|[*`_\s]+$/g, '')   // markdown heading/bold/code wrappers
    .replace(/^["'\u201c\u201d]+|["'\u201c\u201d]+$/g, '') // quote wrappers
    .replace(/^(?:title\s*:\s*)/i, '')      // "Title: ..." label echo
    .replace(/\s+/g, ' ')
    .trim();
  return screenTitle(cleaned)?.slice(0, 200) ?? null;
}

/** The title in a plain-text answer to a prompt that asked with TITLE_TAG_ASK, cleaned; null when it gave none. */
export function cleanTitleAnswer(answer: string): string | null {
  return cleanTitle(taggedTitle(answer));
}
