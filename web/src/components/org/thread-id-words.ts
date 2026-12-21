/**
 * A thread card's face never shows an internal thread id as text (QA round 2 of 2026-12-20; the user's
 * rule: he never reads an internal id). The words a node or Walnut wrote name other threads by id:
 * Walnut's own line on a replaced card ("Asked now in "X" (th-...)", core/org/thread-ended.ts
 * replacedLine), a node's "the hedge part waits on th-...". Those words are stored as written (the
 * server reads them back: thread-ended.ts REPLACED_LINE_RE, ask-taken.ts); only what the card draws
 * changes, so every comparison of words (the head's line against the body, sameWords) still reads
 * the stored text.
 *
 * Two ways in, one rule (withoutThreadIds):
 *   - the card's plain-text lines (its head's line, its latest line, the folded row, the decision's
 *     question, the opener's source) call it as they draw;
 *   - its rich words (AgentText) read it from CardWordsContext, which every card provides
 *     (OrgThreads.tsx ThreadItem); with thread_id_links on an id there is a link he asked for
 *     (utils/id-links.ts), so the rich words keep it (cardRichWords).
 * The developer switch's id mark (ThreadIdMark) is a control he asked for, not words: untouched.
 * Guard: tests/web/thread-card-face-round2.test.ts (1). Pure.
 */
import { threadLinksOn } from '@/utils/thread-link-facts';

/** A thread id as the stores write it, 6 hex or more, bounded so a path, a URL or a longer word never matches. */
const ID = '(?<![\\w./-])`?th-[0-9a-f]{6,}`?(?![\\w-])';
/** An id in brackets, with the space before it: "(th-...)", "（th-...）", "(thread th-...)". */
const BRACKETED = new RegExp(`\\s*[(\\uff08]\\s*(?:thread\\s+)?${ID}\\s*[)\\uff09]`, 'gi');
const BARE = new RegExp(ID, 'gi');
/** What a line holds besides its ids when it is only a pointer: bullets, ticks, punctuation, the words thread/card/id. */
const POINTER_REST = /[\s`*_\-•·:,;.()（）]|\b(?:thread|card|id)\b/gi;

/** `text` with every thread id taken out of what it says. `own`: the card's own id ("this thread"). */
export function withoutThreadIds(text: string, own?: string): string {
  if (!text || !/th-[0-9a-f]{6}/i.test(text)) return text;
  const lines = text.split('\n').flatMap((line) => {
    if (!new RegExp(ID, 'i').test(line)) return [line];
    // A line that is only a pointer to a thread says nothing once its id is gone.
    if (!line.replace(BARE, '').replace(POINTER_REST, '')) return [];
    const out = line.replace(BRACKETED, '').replace(BARE, (m) => (own && m.replace(/`/g, '') === own ? 'this thread' : 'another thread'));
    return [out.replace(/ +([.,;:!?])/g, '$1').replace(/ {2,}/g, ' ')];
  });
  return lines.join('\n');
}

/** What a card's rich words show: ids out, unless thread_id_links makes each one a link he asked for. */
export function cardRichWords(text: string): string {
  return threadLinksOn() ? text : withoutThreadIds(text);
}
