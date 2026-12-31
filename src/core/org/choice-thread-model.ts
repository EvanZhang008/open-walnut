/**
 * A Board choice held by a thread (experiment `brief_off`, step 5 of "Only Threads": the Board
 * keeps the leader's own overview, and what it asks the user becomes a thread). An unanswered
 * `<walnut-choice>` on a leader's Board waits on him as a needs thread of that leader, carrying
 * the choice's title, its options and its recommended one (`choice`); the card answers through
 * the Board's own choice route, so the Board and the thread are one decision, answered in either
 * place. The same shape a decision letter takes (letter-thread-model.ts).
 *
 * The thread id comes from the Board and the choice id (choiceThreadId), so one choice has one
 * thread however often it is synced and wherever the thread moved since.
 *
 * Pure: each function takes the file and returns the next one. boards/choice-threads.ts runs them
 * under the threads file lock.
 */
import type { OrgThread, ThreadsFile, ThreadWriter } from './threads-model.js';
import { clipTo as clip } from './thread-answer-max.js';
import { DECISION_ACK_OUTCOME, isDecisionAck } from './decision-ack.js';
import type { HisHeldWords } from './held-his-words.js';
import { heldThreadId, holdsHeld, openHeldThread, type HeldOutcome } from './held-thread-model.js';
import { BOARD_CHOICE_REF } from './held-marks.js';
import type { ThreadChoice } from './thread-mark-types.js';
export type { ThreadChoice } from './thread-mark-types.js';

const TITLE_MAX = 120;
const OPTIONS_MAX = 8;
const LABEL_MAX = 200;

/** What a Board choice asks now, as its thread says it. With no title those words are every such choice's, so its options (`offers`) tell which question it is. */
export function choiceAsks(spec: { title?: string; options: ThreadChoice['options'] }): { asks: string; offers?: ThreadChoice['options'] } {
  const title = clip(spec.title?.trim() ?? '', TITLE_MAX);
  return title ? { asks: title } : { asks: 'Answer the choice on its Board.', offers: optionsKept(spec.options) };
}
const optionsKept = (options: ThreadChoice['options']): ThreadChoice['options'] => options.slice(0, OPTIONS_MAX).map((o) => ({ value: o.value, label: clip(o.label, LABEL_MAX) }));

/** The one thread id of a Board choice's thread. */
export function choiceThreadId(board: string, choiceId: string): string {
  return heldThreadId('choice', `${board}/${choiceId}`);
}

const isStr = (v: unknown): v is string => typeof v === 'string';

/** The field as read from disk: kept only whole, else dropped (the thread reads as an ordinary one). */
export function normalizeThreadChoice(v: unknown): ThreadChoice | undefined {
  const x = v as Partial<ThreadChoice> | undefined;
  if (!x || typeof x !== 'object' || !isStr(x.board) || !x.board || !isStr(x.id) || !x.id) return undefined;
  const options = optionsKept((Array.isArray(x.options) ? x.options : [])
    .filter((o): o is ThreadChoice['options'][number] => !!o && typeof o === 'object' && isStr(o.value) && isStr(o.label)));
  return {
    board: x.board, id: x.id, options,
    ...(isStr(x.task) && x.task ? { task: x.task } : {}),
    ...(isStr(x.recommended) && options.some((o) => o.value === x.recommended) ? { recommended: x.recommended } : {}),
    ...(x.off === true ? { off: true as const } : {}),
    ...(x.done === true ? { done: true as const } : {}),
    ...(x.moot === true ? { moot: true as const } : {}), ...(isStr(x.again) && x.again ? { again: x.again } : {}),
  };
}

/** The thread still waits on him for its Board choice: open, in needs, holding a choice not ended or set aside. */
export function holdsChoice(t: Pick<OrgThread, 'closed' | 'state' | 'choice'>): boolean {
  return holdsHeld(t, 'choice');
}

export interface ChoiceThreadInput {
  choice: { board: string; id: string; task?: string; title: string; options: ThreadChoice['options']; recommended?: string };
  /** The Board's task: its session wrote the choice. */
  by: ThreadWriter;
  at: string;
}

/**
 * The choice's thread on `file`: opened in needs when the file has none with its id; one set aside
 * when the experiment went off holds it again; any other (open, closed by him or its node, ended,
 * a pointer to where it moved) is left as it is. Never two.
 */
export function openChoiceThread(file: ThreadsFile, input: ChoiceThreadInput, takenBack = false): { file: ThreadsFile; thread: OrgThread; changed: 'opened' | 'reopened' | null } {
  const c = input.choice;
  const id = choiceThreadId(c.board, c.id);
  return openHeldThread(file, 'choice', id, () => {
    const title = clip(c.title, TITLE_MAX) || 'A choice on the Board waits for you';
    return {
      id, title, titled: true, ask: title, state: 'needs',
      messages: [],
      opener: { text: title, at: input.at, from: 'node', ref: BOARD_CHOICE_REF, by: input.by },
      ...(c.task && c.task !== c.board ? { tasks: [c.task] } : {}),
      createdAt: input.at, updatedAt: input.at, by: input.by,
      choice: normalizeThreadChoice({ board: c.board, id: c.id, task: c.task, options: c.options, recommended: c.recommended })!,
    };
  }, input.at, input.by, takenBack);
}

/** How the choice ended, as its thread says it (held-thread-model.ts HeldOutcome). */
export type ChoiceOutcome = HeldOutcome;

/** The Board's answer record, in the words its thread says it with. `asks`: what the Board asks there now (choiceAsks). Pure. */
export function choiceOutcome(answer: { over?: true; drewTo?: string; option: string; label?: string; text?: string; by?: string; by_name?: string; text_by?: string; text_by_name?: string }, asks?: ReturnType<typeof choiceAsks>): ChoiceOutcome {
  if (answer.over) return { kind: 'moot', words: answer.text ?? '', ...(answer.text?.trim() ? { why: clip(answer.text, 300) } : {}) };
  const said = [answer.option ? (answer.label || answer.option) : '', answer.text?.trim() ? `“${clip(answer.text, 300)}”` : ''].filter(Boolean).join(' ');
  const agent = answer.option ? answer.by : answer.text_by;
  const name = answer.option ? answer.by_name : answer.text_by_name;
  if (agent && agent !== 'human') return { kind: 'for_him', words: `Answered for you by ${name || 'another task'}: ${said || 'an answer'}`, ...asks };
  if (!answer.option && isDecisionAck(answer.text)) return { kind: 'his', ack: true, words: DECISION_ACK_OUTCOME, ...asks };
  return { kind: 'his', words: `You answered: ${said || 'an answer'}`, ...(answer.option ? { pick: { id: answer.option, label: answer.label || answer.option } } : {}), ...(answer.option && answer.drewTo ? { drewTo: answer.drewTo } : {}), ...asks };
}

/** The user's own words as the whole answer of a choice (no option picked), or undefined: his message on its thread (held-his-words.ts). Pure. */
export function choiceHisWords(board: string, id: string, answer: { option: string; at: string; text?: string; text_at?: string; text_by?: string; images?: string[] }, picturePath: (name: string) => string): HisHeldWords | undefined {
  if (answer.option || (!answer.text?.trim() && !answer.images?.length) || (answer.text_by && answer.text_by !== 'human') || isDecisionAck(answer.text)) return undefined;
  const at = answer.text_at ?? answer.at;
  return { text: answer.text ?? '', at, key: choiceWordsKey(board, id, at), ...(answer.images?.length ? { images: answer.images.map(picturePath) } : {}) };
}

/** Names his answer in words, so its message is filed once and found again (its session is stamped once it is delivered). Pure. */
export const choiceWordsKey = (board: string, id: string, at: string): string => `${choiceThreadId(board, id)}:${at}`;

