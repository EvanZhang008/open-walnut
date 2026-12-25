/**
 * What he picked on a decision letter or a Board choice a thread holds, or held, as the item's own record has it: for the
 * repair of questions settled before their message kept the pick (thread-questions-lost.ts). Read only.
 */
import type { HeldKind } from './held-marks.js';
import { pickIn, type ItemEnd } from './thread-picked.js';
import type { Picked } from './thread-ask-choices.js';

/** `pick`: none when he wrote back, another task answered, or nobody did. `asks`, `offers`: what a Board asks there now. */
export interface ItemAnswer extends Pick<ItemEnd, 'asks' | 'offers'> { pick?: Picked; at?: string }

/** The answer of the item `mark` names; null when its record is gone. */
export async function itemAnswer(kind: HeldKind, mark: { id?: unknown; board?: unknown }): Promise<ItemAnswer | null> {
  if (typeof mark.id !== 'string') return null;
  if (kind === 'letter') {
    const [{ getLetter, WITHDRAWN_ACTION_ID }, { letterOutcome }] = await Promise.all([import('../human-inbox/store.js'), import('../human-inbox/letter-threads.js')]);
    const l = await getLetter(mark.id, { deferBodies: true });
    const end = l && letterOutcome(l, WITHDRAWN_ACTION_ID);
    return l && { ...(end ? { pick: pickIn(end) } : {}), ...(l.answered ? { at: new Date(l.answered.at).toISOString() } : {}) };
  }
  if (typeof mark.board !== 'string') return null;
  const [{ getBoard }, { choiceSpecs }, { choiceAsks, choiceOutcome }] = await Promise.all([import('../boards/board-store.js'), import('../boards/board-html.js'), import('./choice-thread-model.js')]);
  const board = await getBoard(mark.board), answer = board?.choices?.[mark.id];
  if (!board || !answer) return null;
  const specs = choiceSpecs(board.html), spec = Object.hasOwn(specs, mark.id) ? specs[mark.id] : undefined;
  return { pick: pickIn(choiceOutcome(answer)), at: answer.at, ...(spec && choiceAsks(spec)) };
}
