/**
 * What a session reads when the user pressed a button it wrote (a decision card's option, a letter's action,
 * a Board choice, the options of its report's question): that it was a press, and every button that stood
 * there. The press itself reaches it as the button's label, in words the session wrote and he sent.
 *
 * A label can be in either voice: a card may offer "repaint the shed, I do it" and "repaint the shed, you do
 * it yourself". A press of the first means the session does it, but a session that reads the bare label as the
 * user's own words takes "I" for the user and waits. This is worst with the card out of the conversation (after
 * a compaction); with the card's own buttons beside the press, a model reads it right in either voice. The line
 * never says whose voice a label is in: a line that does breaks the labels written in the other one.
 *
 * And it never says something false: a line that calls typed words a press makes the session read his own "I"
 * as its label. Only a message that is exactly a label is a press. A label with more words after it is what a
 * press with words beside it sends and what he may have typed, alike: that line names the button and leaves the
 * rest to him. Words Walnut itself read as a pick are told as typed, with the button they were read as. Where the
 * send does not say which of the two it was, the line says only that he chose it.
 *
 * It rides only the message that carries the press, once, and holds at most PRESSED_MAX_BYTES: the details
 * give way first, then the labels' ends. Every delivery of a press calls this one function
 * (tests/core/pressed-button-guard.test.ts). Pure.
 */
import { cutEnd } from './text-cut.js';
import { isDecisionAck } from './org/decision-ack.js';

export interface PressedOption { label: string; detail?: string }

/** Where the button stood, as the sentence names it. */
export type PressedOn = 'decision card' | 'letter' | 'Board choice' | 'question';

/** The buttons a message is, or opens with (`more`: words of his follow them). */
export interface ButtonsSaid { picked: readonly string[]; more?: true }

/** A press as a session is told it: where, the buttons that stood there, and what his message was. With no `picked`, a press of one. */
export interface PressedButton extends Partial<ButtonsSaid> {
  on: PressedOn;
  options: readonly PressedOption[];
  /** The question that stood over them, where his message does not say it: what he read, which the card's newest words may not name. */
  ask?: string;
  /** The button he had pressed there before: this press changes it (org/thread-repick.ts). */
  was?: string;
  /** He typed these words, and Walnut read them as the button in `picked`: no press. */
  typed?: string;
  /** The send does not say whether he pressed it or typed its label. */
  unsaid?: true;
  /** The page says he pressed it, and his message does not open with it: any other words there may be his own. */
  ownWords?: true;
  /** Only the pressed button is known where this is told (org/card-note.ts), not the others beside it: the line lists none. */
  onlyPicked?: true;
}

/** Each place as the line names it. A card may have been handed over with its thread: the task that reads this did not write it. */
const PLACE: Record<PressedOn, string> = {
  'decision card': 'decision card on this thread', letter: 'letter you wrote', 'Board choice': 'Board choice you wrote', question: 'question you wrote',
};

export const PRESSED_MAX_BYTES = 700;
const DETAIL_CUTS = [160, 110, 80, 50, 25, 0];
const LABEL_MAX = 120;
/** The question keeps this much of itself while the details give way, and half once the labels must too. */
const ASK_MAX = 160, ASK_CUT = 80;
const LABEL_CUTS = [80, 50, 30, 15];

const bytes = (s: string): number => Buffer.byteLength(s, 'utf8');

/** One line of at most `max` characters. */
function oneLine(text: string, max: number): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length <= max ? flat : `${flat.slice(0, cutEnd(flat, max - 1)).trimEnd()}\u2026`;
}

/**
 * The label `text` is, or opens with when one of `ends` follows it; the longest that fits, so a label that
 * holds another one is never read as the short one with words after it. `as`: how both are compared.
 */
export function openingLabel(text: string, labels: readonly string[], ends: readonly string[], as = (s: string): string => s.trim()): string | null {
  const said = as(text);
  return labels.filter((l) => { const n = as(l); return !!n && (said === n || ends.some((e) => said.startsWith(n + e))); })
    .sort((a, b) => as(b).length - as(a).length)[0] ?? null;
}

/**
 * The buttons his message is, or opens with; null when it names none that way. A press sends the label alone,
 * or the label with his words on the lines under it; `card`: words of a card answer (user-status.ts
 * askAnswerText), which joins the two with ". ". `several`: more than one could be ticked, sent joined with
 * ", " and nothing else between them: a label with a comma and other words after it is a sentence he typed, no
 * press. Labels are compared letter for letter: "no" typed for "No" is no button.
 */
export function buttonsIn(text: string, labels: readonly string[], how: { card?: boolean; several?: boolean } = {}): ButtonsSaid | null {
  if (isDecisionAck(text)) return null;
  const ends = how.card ? ['\n', '. ', ...(how.several ? [', '] : [])] : ['\n'];
  const picked: string[] = [];
  let rest = text.trim().replace(/[^\S\n]+\n/g, '\n');
  for (let next: string | null = rest; next !== null;) {
    const label = openingLabel(next, labels, ends);
    // Words of his after the comma, not the next label: the whole is his sentence.
    if (label === null) return null;
    picked.push(label);
    rest = next.slice(label.trim().length);
    next = how.several && rest.startsWith(', ') ? rest.slice(2) : null;
  }
  return picked.length ? { picked, ...(rest ? { more: true as const } : {}) } : null;
}

/** The labels `text` is, two or more of them joined with ", ", each once, and nothing else: options he ticked and sent together. Pure. */
export function severalIn(text: string, labels: readonly string[]): readonly string[] | undefined {
  const said = buttonsIn(text, labels, { card: true, several: true });
  return said && !said.more && said.picked.length > 1 && new Set(said.picked).size === said.picked.length ? said.picked : undefined;
}

/** A press as another task is told it, whose decision that place was: the quoted words are a button there, not his. */
export const pressedThere = (label: string): string => `he pressed its button "${label}"`;

/**
 * The line, or '' with no buttons to name. `who` pressed it: the user, unless another of his tasks
 * answered in his place.
 */
export function pressedButtonLine(press: PressedButton, who = 'the user'): string {
  const options = press.options.filter((o) => o.label.trim());
  if (!options.length) return '';
  const quoted = (text: string, max: number): string => JSON.stringify(oneLine(text, max));
  const picked = press.picked ?? [];
  const [s, it, this_] = picked.length > 1 ? ['s', 'them', 'these'] : ['', 'it', 'this'];
  const Who = `${who.charAt(0).toUpperCase()}${who.slice(1)}`;
  const head = (max: number): string => {
    const names = picked.map((l) => quoted(l, max)).join(', ');
    if (press.typed !== undefined) return `${Who} typed ${quoted(press.typed, max)}; Walnut read it as the button${s} ${names}.`;
    if (press.was !== undefined) return `${Who} changed their pick on the ${PLACE[press.on]}: it was ${quoted(press.was, max)}, it is now ${names}. Go by the new one.`;
    if (press.ownWords) return `${Who} pressed the button${s} ${names} on the ${PLACE[press.on]}; any other words in the message are their own.`;
    if (press.more) return `${Who}'s message opens with the button${s} ${names} of the ${PLACE[press.on]}; the words after ${it} are their own.`;
    if (press.unsaid) return `${Who} chose ${this_} option${s} on the ${PLACE[press.on]}.`;
    return `${Who} pressed ${this_} button${s} on the ${PLACE[press.on]}; they did not type ${it}.`;
  };
  const line = (labelMax: number, detailMax: number, shown = options.length, askMax = ASK_CUT): string => {
    if (press.onlyPicked) return head(labelMax);
    const buttons = options.slice(0, shown).map((o) => {
      const detail = detailMax && o.detail ? oneLine(o.detail, detailMax) : '';
      return `${quoted(o.label, labelMax)}${detail ? ` (${detail})` : ''}`;
    });
    if (shown < options.length) buttons.push(`and ${options.length - shown} more`);
    return `${head(labelMax)} Its buttons: ${buttons.join('; ')}.${press.ask?.trim() ? ` The question over them: ${quoted(press.ask, askMax)}` : ''}`;
  };
  const fits = (text: string): boolean => bytes(text) <= PRESSED_MAX_BYTES;
  for (const max of DETAIL_CUTS) { const text = line(LABEL_MAX, max, options.length, ASK_MAX); if (fits(text)) return text; }
  for (const max of LABEL_CUTS) { const text = line(max, 0); if (fits(text)) return text; }
  // Only a Board choice can hold more buttons than that.
  for (let n = options.length - 1; n > 1; n--) { const text = line(LABEL_CUTS.at(-1)!, 0, n); if (fits(text)) return text; }
  return line(LABEL_CUTS.at(-1)!, 0, 1);
}
