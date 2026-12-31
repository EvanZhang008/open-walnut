/**
 * Whether his message is a button of the decision it answers, or opens with one, with the buttons that stood
 * there, for the line its session reads (pressed-button.ts, which says why the two are told apart). A press
 * goes as the button's label, so it is found by its first line, or in a card answer (`Answer to "<ask>": ...`,
 * user-status.ts askAnswerText) by the label its words open with (buttonsIn). Nothing else in his words is read.
 */
import type { AskForm, AskOption, UserStatus } from '../user-status.js';
import { cardAnswerReadings } from '../user-status.js';
import { buttonsIn, buttonsOfQuestion, type PressedButton } from '../pressed-button.js';
import { cardAnswerFit } from './card-answer-thread.js';
import { pressedQuestion } from './pressed-question.js';
import { optionOf } from './thread-repick.js';
import type { ThreadCapture, ThreadHintState } from './thread-capture.js';
import type { OrgThread, ThreadMessage } from './threads-model.js';

const YES_NO: AskOption[] = [{ id: 'yes', label: 'Yes' }, { id: 'no', label: 'No' }];

const labelsOf = (options: readonly { label: string }[]): string[] => options.map((o) => o.label);
/** The buttons a question's form shows: its choices, or Yes and No. Pure. */
export const formButtons = (form: Pick<AskForm, 'kind' | 'options'>): readonly AskOption[] => (form.kind === 'yes_no' ? YES_NO : form.options ?? []);

/**
 * His press on the card of thread `t`. `took`: the decision his filed message ended, whose choices left the
 * card with it (threads-model.ts fileMessage), so a reply filed before its send still names them.
 */
export function pressedOnThread(t: OrgThread, text: string, took?: ThreadMessage['took']): PressedButton | undefined {
  const frame = cardAnswerFit([t], text)?.card.words;
  const shown: PressedButton[] = [
    { on: 'decision card', options: took?.options ?? t.options ?? [], ...((ask) => (ask && frame === undefined ? { ask } : {}))(took ? took.ask : t.ask) },
    { on: 'letter', options: (t.letter?.options ?? []).map((o) => ({ label: o.label, ...(o.description ? { detail: o.description } : {}) })) },
    { on: 'question', options: (t.reportAsk?.options ?? []).map((label) => ({ label })) },
  ];
  for (const p of shown) {
    const how = { card: frame !== undefined }, said = p.on === 'question' ? buttonsOfQuestion(frame ?? text, labelsOf(p.options), how, t.reportAsk?.several) : buttonsIn(frame ?? text, labelsOf(p.options), how);
    if (said) return { ...p, ...said };
  }
  return undefined;
}

/** His press as his filed message `m` keeps it: a pick, or one that changes his earlier pick on that decision (thread-repick.ts). */
export function pressOf(t: OrgThread, m: Pick<ThreadMessage, 'text' | 'took' | 'repick' | 'onQuestion'>): PressedButton | undefined {
  // A question the card asks no more, which his page still drew: said with its words, for the card shows another by now.
  const { named, askId, pick, several } = m.onQuestion ?? {};
  if (several) return undefined;
  const on = named && askId && pick !== undefined && !m.repick ? pressedQuestion(t, m.text, { ask: askId, pick }) : undefined;
  if (on && !on.waits) return { on: 'decision card', options: on.options.map((label) => ({ label })), picked: [pick!], ...(on.ask ? { ask: on.ask } : {}) };
  if (!m.repick) return m.took && pressedOnThread(t, m.text, m.took);
  const { was, options } = m.repick, picked = optionOf(m, options, undefined);
  return picked ? { on: 'decision card', options: options.map((label) => ({ label })), picked: [picked], was } : undefined;
}

/** His press on the options of the task's own question (its status ask), sent as a card answer that quotes it. */
export function pressedOnAsk(status: Pick<UserStatus, 'askForm'> | undefined, text: string): PressedButton | undefined {
  const form = status?.askForm;
  const options = form ? formButtons(form) : [];
  if (!form || !options.length) return undefined;
  for (const r of cardAnswerReadings(text)) {
    const said = r.ask === form.summary ? buttonsIn(r.words, labelsOf(options), { card: true, several: form.kind === 'multi' }) : null;
    if (said) return { on: 'question', options, ...said };
  }
  return undefined;
}

/** His words answering a letter with no button named: the button they are, or open with (sent from its thread, or as the answer to a question it holds). */
export function pressedOnLetter(options: PressedButton['options'], text: string): PressedButton | undefined {
  for (const words of [text, ...cardAnswerReadings(text).map((r) => r.words)]) {
    const said = buttonsIn(words, labelsOf(options), { card: true });
    if (said) return { on: 'letter', options, ...said };
  }
  return undefined;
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
