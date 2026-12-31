/**
 * Where an external prefill lands in what is already typed (ChatInput's prefill
 * effect). Pure, so the order rules are tested without a browser.
 *
 *   replace     the prefill alone; what was typed goes
 *   keep-draft  the prefill first, the typed sentence after it (an injected block)
 *   append      the typed sentence, then the prefill (a reference joins the sentence)
 *   stack       a quote from the transcript's Quote / Comment: the first one leads
 *               the message like keep-draft; once the box holds a quote, each new
 *               one goes at the END, so quotes and their comments read in the order
 *               they were added, however many the user collects before sending
 *   attach      a block added from beside the chat (terminal output, a selection in
 *               Changed or Files): always after what is typed, as its own paragraph,
 *               so blocks read in the order added
 *   restore     a message handed back to be sent again (a rewind): after what is
 *               typed, as its own paragraph, the caret at its end, where the box
 *               scrolls to (placed first, a draft of four lines or more pushed it
 *               out of view); a box that already holds exactly that message keeps
 *               it once
 *   handed-back what a Stop gives back: in front of what is typed, as its own
 *               paragraph, by the one rule of a send that came back
 *               (draft-send-news.ts refusedInFront), the caret at the end of the box
 *
 *   withdraw    words a Stop gave back whose question he answered elsewhere since: that
 *               paragraph goes, exactly as it was given back, and nothing else he typed;
 *               one he changed since is his own and stays
 *
 * Only 'replace' throws typed words away (and 'withdraw' the ones it names). A session's composer never gets it
 * (tests/web/prefill-place.test.ts): a rewind's text or a code selection must not
 * replace a half-typed sentence.
 */
import { refusedInFront } from '@/utils/draft-send-news';

export type PrefillMode = 'replace' | 'keep-draft' | 'append' | 'stack' | 'attach' | 'restore' | 'handed-back' | 'withdraw';

export interface PlacedPrefill {
  text: string;
  /** 'block': the caret goes to the end of the prefill; 'end': the end of the text. */
  caret: 'block' | 'end';
}

const HOLDS_QUOTE = /^>/m;
/** A `> npm test` inside a code fence is not a quote. */
const FENCED = /^(```|~~~)[^\n]*\n[\s\S]*?(^\1[^\n]*$|(?![\s\S]))/gm;

function holdsQuote(text: string): boolean {
  return HOLDS_QUOTE.test(text.replace(FENCED, ''));
}

/** `typed` without the paragraph `gone`, or as it was when it holds none exactly so. */
function without(typed: string, gone: string): string {
  const words = gone.trim();
  if (!words) return typed;
  if (typed.trim() === words) return '';
  for (let at = typed.indexOf(words); at >= 0; at = typed.indexOf(words, at + 1)) {
    const before = typed.slice(0, at), after = typed.slice(at + words.length);
    if ((!before.trim() || /\n\s*\n\s*$/.test(before)) && (!after.trim() || /^\s*\n\s*\n/.test(after))) return before.trim() ? `${before.trimEnd()}${after.trim() ? `\n\n${after.trimStart()}` : ''}` : after.trimStart();
  }
  return typed;
}

export function placePrefill(mode: PrefillMode, typed: string, prefill: string): PlacedPrefill {
  if (mode === 'replace') return { text: prefill, caret: 'block' };
  if (mode === 'append') {
    const head = typed.replace(/\s+$/, '');
    return { text: head ? `${head} ${prefill}` : prefill, caret: 'end' };
  }
  if (mode === 'attach') {
    const head = typed.replace(/\s+$/, '');
    return { text: head ? `${head}\n\n${prefill}` : prefill, caret: 'end' };
  }
  if (mode === 'restore') {
    const head = typed.replace(/\s+$/, '');
    const alone = !head.trim() || head.trim() === prefill.trim();
    return { text: alone ? prefill : `${head}\n\n${prefill}`, caret: 'end' };
  }
  if (mode === 'withdraw') return { text: without(typed, prefill), caret: 'end' };
  if (mode === 'handed-back') return { text: refusedInFront(prefill, typed), caret: 'end' };
  if (mode === 'stack' && holdsQuote(typed)) {
    return { text: `${typed.replace(/\s+$/, '')}\n\n${prefill}`, caret: 'end' };
  }
  const tail = typed.trimStart();
  return { text: tail ? `${prefill}${tail}` : prefill, caret: 'block' };
}
