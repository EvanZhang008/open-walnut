/**
 * Whether his message pressed a button of the decision it answers, with the buttons that stood there, for the
 * line its session reads (pressed-button.ts). A press goes as the button's label, so it is told from typed
 * words by the marks its filing reads already: a first line that is one of the card's choices
 * (thread-return.ts picksChoice), or a card answer (`Answer to "<ask>": ...`, user-status.ts askAnswerText)
 * whose words are one (card-answer-thread.ts pickedLabel). Nothing else in his words is read.
 */
import type { AskOption, UserStatus } from '../user-status.js';
import { cardAnswerReadings } from '../user-status.js';
import type { PressedButton } from '../pressed-button.js';
import { cardAnswerFit, pickedLabel } from './card-answer-thread.js';
import { picksChoice } from './thread-return.js';
import type { ThreadCapture, ThreadHintState } from './thread-capture.js';
import type { OrgThread, ThreadMessage } from './threads-model.js';

const YES_NO: AskOption[] = [{ id: 'yes', label: 'Yes' }, { id: 'no', label: 'No' }];

const pressedOne = (options: AskOption[], text: string, inFrame: boolean): boolean =>
  picksChoice({ options }, text) || (inFrame && pickedLabel(text, options.map((o) => o.label)) !== null);

/**
 * His press on the card of thread `t`. `took`: the decision his filed message ended, whose choices left the
 * card with it (threads-model.ts fileMessage), so a reply filed before its send still names them.
 */
export function pressedOnThread(t: OrgThread, text: string, took?: ThreadMessage['took']): PressedButton | undefined {
  const frame = cardAnswerFit([t], text)?.card.words;
  const shown: PressedButton[] = [
    { on: 'decision card', options: took?.options ?? t.options ?? [] },
    { on: 'letter', options: (t.letter?.options ?? []).map((o) => ({ label: o.label, ...(o.description ? { detail: o.description } : {}) })) },
    { on: 'question', options: (t.reportAsk?.options ?? []).map((label) => ({ label })) },
  ];
  return shown.find((p) => pressedOne(p.options.map((o) => ({ id: o.label, label: o.label })), frame ?? text, frame !== undefined));
}

/** His press on the options of the task's own question (its status ask), sent as a card answer that quotes it. */
export function pressedOnAsk(status: Pick<UserStatus, 'askForm'> | undefined, text: string): PressedButton | undefined {
  const form = status?.askForm;
  const options = form?.kind === 'yes_no' ? YES_NO : form?.options;
  if (!form || !options?.length) return undefined;
  return cardAnswerReadings(text).some((r) => r.ask === form.summary && pressedOne(options, r.words, true)) ? { on: 'question', options } : undefined;
}

/**
 * The threads hint of one message with his press on it: the filing's own, or, where nothing about threads is
 * told (a task that keeps none), the press alone.
 */
export function hintWithPress(capture: Pick<ThreadCapture, 'hint' | 'silent'> | null, onAsk: PressedButton | undefined): ThreadHintState | undefined {
  const own = capture && !capture.silent ? capture.hint : undefined;
  // The thread keeps only the labels of its task's question: the ask itself has the lines under them too.
  const there = capture?.hint.pressed;
  const pressed = there?.on === 'question' ? onAsk ?? there : there ?? onAsk;
  if (!pressed) return own;
  if (own) return { ...own, pressed };
  return { threadId: '', title: '', created: false, duplicate: false, followUp: false, open: [], closed: [], pressed, pressedOnly: true };
}
