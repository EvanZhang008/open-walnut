/**
 * His answer on a card reached the card's own task by the box of a task below (hold-box.ts: his words there are filed on the
 * card of the lead that asks the same decision), and he took it back while the task below had not read it. A task that read it
 * by then is told, or it goes on by an answer that no longer stands. One that did not read it hears nothing: the words left its
 * queue. (A task told of his pick on a card of ANOTHER task is told by pick-follow.ts.)
 */
import { log } from '../../logging/index.js';
import type { OrgThread } from '../org/threads-model.js';
import { asksDecision } from '../org/undecided.js';
import { sendPointerNote, sessionToTell } from './card-answered.js';
import { quoted } from './card-end.js';

const WORDS_MAX = 200;

/** The note: which card, what he had said, and whether that card asks him again. Pure. */
export function takenBackNote(card: { id: string; title: string }, words: string, asksAgain: boolean): { from: string; note: string; body: string } {
  return {
    from: 'Walnut: his decision was changed', note: 'he took back his answer on your card',
    body: [
      `He took back his answer on your card ${card.id} "${quoted(card.title, 80)}"${words.trim() ? `: "${quoted(words, WORDS_MAX)}"` : ''}.${asksAgain ? ' That card asks him again.' : ''}`,
      'If work went by that answer, yours or a task\'s you told, stop it: no answer stands now.',
    ].join('\n'),
  };
}

/** The note of a choice he took back: one sentence, which choice, of which question, and that it waits on him again. Pure. */
export function pickBackNote(card: { id: string; title: string }, { pick, ask }: { pick: string; ask?: string }): { from: string; note: string; body: string } {
  return {
    from: 'Walnut: his decision was changed', note: 'he took back his choice on your card',
    body: `He took back his choice "${quoted(pick, WORDS_MAX)}"${ask ? ` of the question "${quoted(ask, WORDS_MAX)}"` : ''} on your card ${card.id} "${quoted(card.title, 80)}", and that question waits on him again.`,
  };
}

/** `owner` read his answer `words` on its card `threadId` before he took it back: told once. Never throws. */
export const tellTakenBack = (owner: string, threadId: string, words: string): Promise<void> =>
  tell(owner, threadId, (card) => takenBackNote(card, words, !card.closed && asksDecision(card)));

/** The same for a choice he took back (org/thread-pick-back.ts). */
export const tellPickTakenBack = (owner: string, threadId: string, back: { pick: string; ask?: string }): Promise<void> => tell(owner, threadId, (card) => pickBackNote(card, back));

async function tell(owner: string, threadId: string, noteOf: (card: OrgThread) => ReturnType<typeof takenBackNote>): Promise<void> {
  try {
    const [{ taskStoreSnapshot }, { readThreads }] = await Promise.all([import('../task-manager.js'), import('../org/threads-store.js')]);
    const all = await taskStoreSnapshot(), task = all.find((t) => t.id === owner);
    if (!task || task.phase === 'COMPLETE' || task.status === 'done') return;
    const to = await sessionToTell(task, all), card = (await readThreads(owner)).threads.find((t) => t.id === threadId);
    if (to && card) await sendPointerNote(task, to.sid, noteOf(card), { holder: owner, threadId, takenBack: true });
  } catch (err) {
    log.task.warn('answer taken back: the task that read it was not told', { taskId: owner, threadId, error: err instanceof Error ? err.message : String(err) });
  }
}
