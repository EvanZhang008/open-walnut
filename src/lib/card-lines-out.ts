/**
 * Which of a reply's hidden lines are card lines, as a client draws hidden lines. Pure, shared with the web client
 * (web/src/components/sessions/hidden-card-lines-model.ts: with hidden parts shown, a run of thread lines is one
 * closed fold line, and these are thread lines; a reply sent back drawn whole, hidden-asides.tsx, has them out); the
 * phone ports the same cases (tests/fixtures/hidden-lines/no-card-lines.json) under these functions' own names: the
 * phone's private CardTagLines.withoutCardLines is another rule.
 */
import { CARD_TAG_NAME, cardSpans, startsAsCardLine } from './card-tag.js';
import { openingStartsAt, openingsAlone } from './card-open-inline.js';
import { outsideFence } from '../core/org/message-about.js';

const HEAD = `<${CARD_TAG_NAME}`;
const bare = (l: string) => l.replace(/\r$/u, '');
/**
 * A line of its own that is so far a start of a card line ("<", "<walnut-c", `<walnut-card t`), at most three
 * spaces in: a start of the head, or the whole head and then anything (card-tag.ts startsAsCardLine).
 */
const startOfHead = (line: string) => /^ {0,3}</u.test(bare(line)) && (HEAD.startsWith(line.trim()) || startsAsCardLine(line));

/**
 * Each line of hidden text: 'card' when it is a card line, 'held' when it is a card line still being written (only
 * with `streaming`), else null. Outside a code fence only, as the shared parser reads card lines:
 *  - every line of a tag cardSpans spans (one over several lines; a start that never closes is its start line
 *    alone, and while the text streams, held with all after it: more may close it);
 *  - a line with an opening written inline (the one card-open-inline.ts openingsAlone moves), whole;
 *  - a line that starts as a card tag (card-tag.ts startsAsCardLine), whole, words after its close too;
 *  - while the text streams, its last line, held, when it is so far a start of the head, or ends in a start of an
 *    opening after words (openingStartsAt).
 * Every other line is none, a quote of the tag in a sentence or in code too (review rawline r1 L1/L4). Pure.
 */
function cardLineMarks(lines: readonly string[], streaming: boolean): Array<'card' | 'held' | null> {
  const outside = outsideFence(lines.map(bare));
  const marks = new Array<'card' | 'held' | null>(lines.length).fill(null);
  for (const s of cardSpans(lines)) {
    if (s.open && streaming) marks.fill('held', s.start);
    else marks.fill('card', s.start, s.end + 1);
  }
  lines.forEach((l, i) => { if (!marks[i] && outside[i] && (openingsAlone(l).inline.length || startsAsCardLine(l))) marks[i] = 'card'; });
  const last = lines.length - 1;
  if (streaming && outside[last] && (startOfHead(lines[last]) || openingStartsAt(lines[last]) > 0)) marks[last] = 'held';
  return marks;
}

/**
 * A reply's hidden text with every card line taken out, held ones too (2026-12-14, the owner: a thread's card line
 * never shows as a raw tag). For a hidden item drawn whole, where no fold holds its card lines (a reply sent back).
 * Pure; tests/web/hidden-no-card-lines.test.ts is the guard over the class.
 */
export function hiddenWithoutCardLines(text: string, streaming = false): string {
  if (!text || !text.includes('<')) return text;
  const lines = text.split('\n');
  const marks = cardLineMarks(lines, streaming);
  return lines.filter((_l, i) => !marks[i]).join('\n');
}

/**
 * Hidden text still being written with its card line still being written held back (2026-12-14, QA: for about 2 s a
 * half card line was drawn raw while it streamed): it is drawn once it closes, with the card lines, never before.
 * Every whole line stays. Pure.
 */
export function withoutHeldCardLine(text: string): string {
  if (!text || !text.includes('<')) return text;
  const lines = text.split('\n');
  const marks = cardLineMarks(lines, true);
  return lines.filter((_l, i) => marks[i] !== 'held').join('\n');
}

/** Whether a hidden item (a line, or a tag over lines whole) holds card lines only, of any shape, valid or not. Pure. */
export function isCardLinesOnly(item: string): boolean {
  return !!item.trim() && !hiddenWithoutCardLines(item).trim();
}

/**
 * A whole reply drawn as one hidden item (a reply sent back for its language, hidden-asides.tsx): its card lines
 * out, an opening written inline after words moved off them first, so those words stay (no other row draws them).
 * Pure.
 */
export function replyWithoutCardLines(text: string): string {
  return hiddenWithoutCardLines(openingsAlone(text).text);
}
