/**
 * A task that left its decision to an open letter (letter-pointer.ts) is told once how that letter
 * ended: what he answered, or that it asks him no more and why. The letter's own answer goes to the
 * session that sent it, or to nobody for a letter of Walnut's own. One rule with a card's first note
 * (card-answered.ts), whose session, words, send and mark this uses: marked on the report before the
 * send, taken back when the send fails, tried when the task's status changes (user-status-sync.ts)
 * and by the needs re-check clock (runLetterEnds).
 */
import { log } from '../../logging/index.js';
import { letterOutsideSource } from '../human-inbox/letter-outside.js';
import type { LetterRecord } from '../human-inbox/types.js';
import type { DecisionPointer } from '../org/card-pointer.js';
import type { Task } from '../types.js';
import { sendPointerNote, sessionToTell, wordsOf } from './card-answered.js';
import { quoted } from './card-end.js';
import { letterEnd, mayPointAt, readPointedLetters, type LetterEnd } from './letter-pointer.js';

/** The letter as this task may be told of it: `plain` false: by its id alone (its words are a stranger's, or of work this task may not hear of now). */
const named = (id: string, l: LetterRecord | null, plain: boolean): string => `letter ${id}${l && plain ? ` "${quoted(l.subject, 80)}"` : ''}`;

/** Why it asks him no more, after "The letter ... ". Who closed it is not always recorded, so nobody is named. */
export function letterEndWords(l: LetterRecord | null, end: LetterEnd, plain: boolean): string {
  if (!l || end.how === 'gone') return 'is no longer there';
  if (end.how === 'other_host') return 'no longer asks for the sign-in of your machine';
  const back = l.answered?.actionId === 'withdrawn' ? l.answered : undefined;
  const why = plain ? (back?.freeText ?? l.settled?.reason)?.trim() : undefined;
  if (back) return `no longer asks him: its sender took it back${why ? ` ("${quoted(why, 200)}")` : ''}`;
  if (why) return `no longer asks him: it was closed ("${quoted(why, 200)}")`;
  return `no longer asks him: it was closed${l.archivedReason === 'task_completed' ? ', since the task that sent it is complete' : ''}`;
}

/** His answer in his words: the option he picked and what he wrote with it or since. */
function answerOf(l: LetterRecord): Array<{ at: string; text: string }> {
  const picked = l.answered;
  const wrote = l.thread.filter((t) => t.from === 'human' && t.delivery?.status !== 'failed' && (!picked || t.at > picked.at));
  return [...(picked ? [{ at: picked.at, text: picked.freeText ? `${picked.label}: ${picked.freeText}` : picked.label }] : []), ...wrote]
    .map((t) => ({ at: new Date(t.at).toISOString(), text: t.text }));
}

function noteOf(id: string, l: LetterRecord | null, end: LetterEnd, plain: boolean, told: boolean): { from: string; note: string; body: string } {
  const place = named(id, l, plain);
  if (end.how === 'answered' && l) {
    const { words, cut } = wordsOf(answerOf(l));
    const whole = `human_inbox_get {"id":"${id}"}`;
    return {
      from: 'Walnut: your decision was answered', note: 'the letter you pointed at was answered',
      body: [
        `${l.answered?.by ? 'A task answered for him' : 'He answered'} the ${place}, which you said asks your decision.`,
        // An option of a stranger's letter is a stranger's words too: read there, inside the frame for them.
        plain ? `The answer: "${words}"${cut ? ` (the start is cut: ${whole} reads the whole)` : ''}` : told ? `Read the answer there: ${whole}.` : 'What the answer says may not be told to this task.',
        'If it decides yours, act on it and do not ask him again. If you still need him, ask it as a new decision.',
      ].join('\n'),
    };
  }
  return {
    from: 'Walnut: the letter you pointed at has ended', note: 'it no longer asks your decision',
    body: [
      `The ${place}, which you said asks your decision, ${letterEndWords(l, end, plain)}.`,
      whatNow(l),
    ].join('\n'),
  };
}

/** A sign-in letter mostly ends because the sign-in was renewed: the step itself says whether it was. */
const whatNow = (l: LetterRecord | null): string => (l?.credentialAsk
  ? 'Try your step again. If it still fails and you need him, ask it yourself as a new decision.'
  : 'If you still need the decision, ask him yourself, as a new one.');

/** The letter of `ref` as it ended, or null: it asks him still, or it could not be read. */
async function endedLetter(ref: DecisionPointer): Promise<{ l: LetterRecord | null; end: LetterEnd } | null> {
  const l = (await readPointedLetters([ref.letter!]))(ref.letter!);
  const end = l === undefined ? null : letterEnd(l, ref);
  return end ? { l: l!, end } : null;
}

export async function tellLetterEnded(taskId: string): Promise<boolean> {
  const { getTask, taskStoreSnapshot } = await import('../task-manager.js');
  const task = await getTask(taskId).catch(() => null);
  const ref = task?.status_report?.decision_owner;
  if (!task || !ref?.letter || ref.told_at || task.phase === 'COMPLETE' || task.status === 'done' || task.plugin_only) return false;
  const read = await endedLetter(ref);
  if (!read) return false;
  const { l, end } = read;
  const all = await taskStoreSnapshot();
  const to = await sessionToTell(task, all);
  // With no words of his to bring, a turn that runs is left to end: it may write a report without this pointer.
  if (!to || (end.how !== 'answered' && to.inTurn)) return false;
  const told = !l || await mayPointAt(task, l, all);
  const { markCardAnswerTold } = await import('./report-set.js');
  const toldAt = new Date().toISOString();
  // Marked first: two passes never send two notes.
  if (!(await markCardAnswerTold(taskId, ref.letter, toldAt))) return false;
  // Its own letter's answer is on its way to its session already (letter-ops.ts).
  const last = l?.thread.filter((t) => t.from === 'human').at(-1)?.delivery?.status;
  if (end.how === 'answered' && l?.sender.taskId === task.id && (last === 'queued' || last === 'deferred' || last === 'pending')) return false;
  const plain = told && !(l && letterOutsideSource(l));
  if (await sendPointerNote(task, to.sid, noteOf(ref.letter, l, end, plain, told), { letterId: ref.letter, end: end.how })) return true;
  await markCardAnswerTold(taskId, ref.letter, toldAt, true);
  return false;
}

/**
 * The clock's pass: every task whose letter ended and was not told (a send that failed, no session, a
 * restart, or a turn that ran then), and a letter that narrowed to other machines, which no event
 * says. The tasks told now. Reads the inbox only when a task points at a letter.
 */
export async function runLetterEnds(): Promise<string[]> {
  const { taskStoreSnapshot } = await import('../task-manager.js');
  const told: string[] = [];
  for (const t of await taskStoreSnapshot()) {
    const ref = t.status_report?.decision_owner;
    if (!ref?.letter || ref.told_at) continue;
    try {
      if (await tellLetterEnded(t.id)) told.push(t.id);
    } catch (err) {
      log.task.warn('letter ends: a pointed letter was not read', { taskId: t.id, letterId: ref.letter, error: err instanceof Error ? err.message : String(err) });
    }
  }
  return told;
}

/** For a task whose own ask came back on him before the note went (card-end.ts pointerEndLine): why, or ''. */
export async function letterEndLine(task: Task, ref: DecisionPointer, all: readonly Task[]): Promise<string> {
  const read = await endedLetter(ref);
  if (!read || read.end.how === 'answered') return '';
  const { l, end } = read;
  const plain = !!l && !letterOutsideSource(l) && await mayPointAt(task, l, all);
  return `You had left this decision to the ${named(ref.letter!, l, plain)}. That letter ${letterEndWords(l, end, plain)}, so your own ask is before him again: keep it only if you still need it, and do not point at that letter.`;
}
