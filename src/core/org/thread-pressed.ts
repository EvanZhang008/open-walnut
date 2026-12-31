/**
 * Whether his message is a button of the decision it answers, or opens with one, with the buttons that stood
 * there, for the line its session reads (pressed-button.ts, which says why the two are told apart). A press
 * goes as the button's label, so it is found by its first line, or in a card answer (`Answer to "<ask>": ...`,
 * user-status.ts askAnswerText) by the label its words open with (buttonsIn). Nothing else in his words is read.
 */
import type { AskForm, AskOption, UserStatus } from '../user-status.js';
import { cardAnswerReadings } from '../user-status.js';
import { choiceIn, type Chosen } from '../ask-options.js';
import { buttonsIn, type ButtonsSaid, type PressedButton } from '../pressed-button.js';
import { cardAnswerFit } from './card-answer-thread.js';
import type { PressRef } from './box-ref.js';
import { pickBy, pressedQuestion } from './pressed-question.js';
import { eachOption, optionOf, waysRead } from './thread-repick.js';
import type { PickBy } from './thread-message-types.js';
import type { ThreadCapture, ThreadHintState } from './thread-capture.js';
import type { OrgThread, ThreadMessage } from './threads-model.js';

const YES_NO: AskOption[] = [{ id: 'yes', label: 'Yes' }, { id: 'no', label: 'No' }];

const labelsOf = (options: readonly { label: string }[]): string[] => options.map((o) => o.label);
/** The buttons a question's form shows: its choices, or Yes and No. Pure. */
export const formButtons = (form: Pick<AskForm, 'kind' | 'options'>): readonly AskOption[] => (form.kind === 'yes_no' ? YES_NO : form.options ?? []);

/** `said` as his agent is told it: pressed, typed (`words`), or chosen where the send does not say which (`by`: pressed-question.ts pickBy). */
const told = ({ asTyped, ...said }: Chosen, words: string, by: PickBy | undefined): ButtonsSaid & Pick<PressedButton, 'typed' | 'unsaid'> =>
  (asTyped || by === 'typed' ? { ...said, typed: words.trim() } : by ? said : { ...said, unsaid: true });

/** `pick`, kept with his message `text`, as his agent is told it: by the reading of his words that is that pick, or opens with it. */
function toldOf(text: string, pick: string, options: readonly string[], by: PickBy | undefined): ReturnType<typeof told> & Pick<PressedButton, 'ownWords'> {
  const picked = eachOption(pick, options), same = (s: Chosen): boolean => s.picked.join('\n') === picked.join('\n');
  for (const words of waysRead(text)) { const said = choiceIn(words, options, { card: true, pressed: by === 'press' }); if (said && same(said)) return told(said, words, by); }
  // The page says he pressed it and his words do not open with it; or an older record, which does not say how he gave it.
  return { picked, ...(by === 'press' ? { ownWords: true } : { more: true }) };
}

/**
 * His press on the card of thread `t`. `took`: the decision his filed message ended, whose choices left the
 * card with it (threads-model.ts fileMessage), so a reply filed before its send still names them.
 */
export function pressedOnThread(t: OrgThread, text: string, took?: ThreadMessage['took'], by?: PickBy): PressedButton | undefined {
  const frame = cardAnswerFit([t], text)?.card.words;
  const shown: PressedButton[] = [
    { on: 'decision card', options: took?.options ?? t.options ?? [], ...((ask) => (ask && frame === undefined ? { ask } : {}))(took ? took.ask : t.ask) },
    { on: 'letter', options: (t.letter?.options ?? []).map((o) => ({ label: o.label, ...(o.description ? { detail: o.description } : {}) })) },
    { on: 'question', options: (t.reportAsk?.options ?? []).map((label) => ({ label })) },
  ];
  for (const p of shown) {
    const how = { card: frame !== undefined }, words = frame ?? text, labels = labelsOf(p.options);
    if (p.on === 'letter') { const said = buttonsIn(words, labels, how); if (said) return { ...p, ...said }; continue; }
    const said = choiceIn(words, labels, { ...how, pressed: by === 'press' });
    if (said) return { ...p, ...told(said, words, by) };
  }
  return undefined;
}

/** His press as his filed message `m` keeps it: a pick, or one that changes his earlier pick on that decision (thread-repick.ts). */
export function pressOf(t: OrgThread, m: Pick<ThreadMessage, 'text' | 'took' | 'repick' | 'onQuestion'>): PressedButton | undefined {
  // A question the card asks no more, which his page still drew: said with its words, for the card shows another by now.
  const { named, askId, pick, by, several } = m.onQuestion ?? {};
  if (several) return undefined;
  const on = (named || by) && askId && pick !== undefined && !m.repick ? pressedQuestion(t, m.text, { ask: askId, pick }) : undefined;
  // One this very message ended keeps its options whole on the message (`took`), each with its line of detail.
  if (on && !on.waits && !(m.took?.options?.length && m.took.askId === askId)) return { on: 'decision card', options: on.options.map((label) => ({ label })), ...(on.ask ? { ask: on.ask } : {}), ...toldOf(m.text, pick!, on.options, by) };
  // The send named the question and the record of it says he chose nothing there: an option's name with more words is his own sentence.
  if (!m.repick) return (m.took || on) && !(named && pick === undefined) ? pressedOnThread(t, m.text, m.took, by) : undefined;
  const { was, options } = m.repick, picked = optionOf(m, options, undefined);
  return picked ? { on: 'decision card', options: options.map((label) => ({ label })), picked: eachOption(picked, options), was } : undefined;
}

/** His press on the options of the task's own question (its status ask), sent as a card answer that quotes it. `press`: what the send said of it. */
export function pressedOnAsk(status: Pick<UserStatus, 'askForm'> | undefined, text: string, press?: PressRef): PressedButton | undefined {
  const form = status?.askForm;
  const options = form ? formButtons(form) : [];
  if (!form || !options.length) return undefined;
  const by = pickBy(press);
  for (const r of cardAnswerReadings(text)) {
    const said = r.ask === form.summary ? choiceIn(r.words, labelsOf(options), { card: true, pressed: by === 'press' }) : null;
    if (said) return { on: 'question', options, ...told(said, r.words, by) };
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
  // Told that his words ended the question with no option chosen, the agent is never told of a button in them too: it could believe either.
  const pressed = there?.on === 'question' ? onAsk ?? there : there ?? (own?.endedAsk ? undefined : onAsk);
  if (!pressed) return own;
  if (own) return { ...own, pressed };
  return { threadId: '', title: '', created: false, duplicate: false, followUp: false, open: [], closed: [], pressed, pressedOnly: true };
}
