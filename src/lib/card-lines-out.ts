/**
 * Which of a reply's hidden lines are card lines, as a client draws hidden lines. Pure, shared with the web client
 * (web/src/components/sessions/hidden-card-lines-model.ts: with hidden parts shown, a run of thread lines is one
 * closed fold line, and these are thread lines; a reply sent back drawn whole, hidden-asides.tsx, has them out); the
 * phone ports the same cases (tests/fixtures/hidden-lines/no-card-lines.json) under these functions' own names: the
 * phone's private CardTagLines.withoutCardLines is another rule.
 */
import { CARD_TAG_NAME, cardSpans, startsAsCardLine } from './card-tag.js';
import { openingStartsAt, openingsAlone } from './card-open-inline.js';
import { aboutHeldAt, aboutStart, outsideFence, stripAboutTag } from '../core/org/message-about.js';
import { hiddenLinesOf } from './reply-parts.js';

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
 * The fold of a reply's hidden lines while the reply is still being written (`raw`, the reply as written so far):
 * the hidden lines with the reply's held end taken off, so a line Walnut hides is drawn there once it is whole,
 * never half and never before it shows what it is (2026-12-14, QA: a half card line drawn raw for about 2 s).
 * The held end is read off the RAW reply, never off the hidden text (2026-12-16, the phone's review: a card line
 * followed by words was the hidden text's last line, so it was held for the rest of the turn):
 *  - the reply's last line while it has no line break after it (any line: it may still grow), with the whole
 *    tag it ends when it closes a tag written over several lines (card-tag.ts cardSpans, message-about.ts
 *    aboutStart), so a tag is never drawn without its end;
 *  - a card tag over several lines not closed yet, from its start line (cardSpans: never in code);
 *  - a tasks line over several lines not closed yet, from its head (message-about.ts aboutHeldAt).
 * Those lines come off the hidden text's end only where they stand there, in their order, so a whole line is
 * never taken. Pure; the phone copies it (stage3/hidefix-port.md).
 */
export function withoutHeldLines(hidden: string, raw: string): string {
  if (!hidden) return hidden;
  const lines = raw.split('\n');
  let from = lines.length - 1;
  const last = lines.length - 1;
  for (const s of cardSpans(lines)) if (s.open || s.end === last) from = Math.min(from, s.start);
  if (raw.includes('<walnut-about')) {
    const about = aboutHeldAt(raw, lines);
    if (about) from = Math.min(from, lines.length - about.lines);
    // A tag over several lines the open last line closes, outside code (in code nothing is hidden to hold).
    if (outsideFence(lines.map(bare))[last]) from = Math.min(from, aboutStart(lines, last));
  }
  const held = lines.slice(from).map((l) => l.trim()).filter(Boolean);
  const out = hidden.split('\n');
  let end = out.length;
  while (end > 0 && !out[end - 1]!.trim()) end--;
  for (let k = held.length - 1; k >= 0 && end > 0 && out[end - 1]!.trim() === held[k]; k--) {
    end--;
    while (end > 0 && !out[end - 1]!.trim()) end--;
  }
  return out.slice(0, end).join('\n');
}

/**
 * The lines of a reply still being written (`raw`, as written so far) that the "Hidden by Walnut" fold under it
 * shows, given what its row shows (`shown`): the lines the strips took out (reply-parts.ts hiddenLinesOf), less its
 * held end (withoutHeldLines). The tasks line is none of them: a saved row has it off its text and out of its hidden
 * lines (history-parse.ts markMessageAbout; drawn as the tasks under the reply), so the fold never draws it, whole or
 * still written. Pure.
 */
export function liveHiddenLines(raw: string, shown: string): string {
  return withoutHeldLines(hiddenLinesOf(stripAboutTag(raw, true), shown), raw);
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
