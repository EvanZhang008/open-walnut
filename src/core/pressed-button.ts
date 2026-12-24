/**
 * What a session reads when the user pressed a button it wrote (a decision card's option, a letter's action,
 * a Board choice, the options of its report's question): that it was a press, and every button that stood
 * there. The press itself reaches it as the button's label, in words the session wrote and he sent.
 *
 * 2026-12-24: a card offered "raise it to Level 1, I do it" and "raise it to Level 1, you click it yourself".
 * He pressed the first, meaning the session does it; it read the bare label as his own words, took "I" for him,
 * and waited for him for six days. With the card out of the conversation (after a compaction) a press of
 * "I do it" was carried out 0 of 20 times on a real model; with the card's own buttons beside it, 119 of
 * 120 presses were read right, in either voice. So the line never says whose voice a label is in: three
 * tried lines that did each broke the labels written in the other one.
 *
 * It rides only the message that carries the press, once, and holds at most PRESSED_MAX_BYTES: the details
 * give way first, then the labels' ends. Every delivery of a press calls this one function
 * (tests/core/pressed-button-guard.test.ts). Pure.
 */
import { cutEnd } from './text-cut.js';

export interface PressedOption { label: string; detail?: string }

/** Where the button stood, as the sentence names it. */
export type PressedOn = 'decision card' | 'letter' | 'Board choice' | 'question';

/** A press as a session is told it: where, and the buttons that stood there. */
export interface PressedButton { on: PressedOn; options: readonly PressedOption[] }

export const PRESSED_MAX_BYTES = 700;
const DETAIL_CUTS = [160, 110, 80, 50, 25, 0];
const LABEL_MAX = 120;
const LABEL_CUTS = [80, 50, 30, 15];

const bytes = (s: string): number => Buffer.byteLength(s, 'utf8');

/** One line of at most `max` characters. */
function oneLine(text: string, max: number): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length <= max ? flat : `${flat.slice(0, cutEnd(flat, max - 1)).trimEnd()}\u2026`;
}

/**
 * The line, or '' with no buttons to name. `who` pressed it: the user, unless another of his tasks
 * answered in his place.
 */
export function pressedButtonLine(press: PressedButton, who = 'the user'): string {
  const options = press.options.filter((o) => o.label.trim());
  if (!options.length) return '';
  const line = (labelMax: number, detailMax: number, shown = options.length): string => {
    const buttons = options.slice(0, shown).map((o) => {
      const detail = detailMax && o.detail ? oneLine(o.detail, detailMax) : '';
      return `${JSON.stringify(oneLine(o.label, labelMax))}${detail ? ` (${detail})` : ''}`;
    });
    if (shown < options.length) buttons.push(`and ${options.length - shown} more`);
    return `${who.charAt(0).toUpperCase()}${who.slice(1)} pressed this button on the ${press.on} you wrote; they did not type it. Its buttons: ${buttons.join('; ')}.`;
  };
  const fits = (text: string): boolean => bytes(text) <= PRESSED_MAX_BYTES;
  for (const max of DETAIL_CUTS) { const text = line(LABEL_MAX, max); if (fits(text)) return text; }
  for (const max of LABEL_CUTS) { const text = line(max, 0); if (fits(text)) return text; }
  // Only a Board choice can hold more buttons than that.
  for (let n = options.length - 1; n > 1; n--) { const text = line(LABEL_CUTS.at(-1)!, 0, n); if (fits(text)) return text; }
  return line(LABEL_CUTS.at(-1)!, 0, 1);
}
