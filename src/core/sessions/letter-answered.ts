/**
 * A task that left its decision to an open letter (letter-pointer.ts) is told once how that letter
 * ended: what he answered, or that it asks him no more and why. The letter's own answer goes to the
 * session that sent it, or to nobody for a letter of Walnut's own. One rule with a card's first note
 * (card-answered.ts), whose session, words, send and mark this uses: marked on the report before the
 * send, taken back when the send fails, tried when the task's status changes (user-status-sync.ts)
 * and by the needs re-check clock (runLetterEnds). An answer another task gave in his place is told as
 * that task's, never as his, and his own, when he answers after it, is told too (tellHisAnswers).
 * A pointer that names the sign-in card ends the same way, with the letter it showed (letterOfEndedCard):
 * he has signed in, and without this note the task's own ask was back on him with no word to the task.
 */
import { log } from '../../logging/index.js';
import { letterOutsideSource } from '../human-inbox/letter-outside.js';
import { ONLY_USER_STEP } from '../human-inbox/letter-ops.js';
import type { LetterRecord } from '../human-inbox/types.js';
import type { DecisionPointer } from '../org/card-pointer.js';
import type { Task } from '../types.js';
import { sendPointerNote, sessionToTell, wordsOf } from './card-answered.js';
import { quoted } from './card-end.js';
import { hisAnswerAt, letterAnswers, letterEnd, letterOfEndedCard, mayPointAt, readPointedLetters, withdrawn, type LetterAnswer, type LetterEnd } from './letter-pointer.js';

/** The letter as this task may be told of it: `plain` false: by its id alone (its words are a stranger's, or of work this task may not hear of now). */
const named = (id: string, l: LetterRecord | null, plain: boolean): string => `letter ${id}${l && plain ? ` "${quoted(l.subject, 80)}"` : ''}`;

/** Why it asks him no more, after "The letter ... ". Who closed it is not always recorded, so nobody is named. */
export function letterEndWords(l: LetterRecord | null, end: LetterEnd, plain: boolean): string {
  if (!l || end.how === 'gone') return 'is no longer there';
  if (end.how === 'signed_in') return 'needs no sign-in now: he did it';
  if (end.how === 'other_host') return 'no longer asks for the sign-in of your machine';
  const back = withdrawn(l) ? l.answered : undefined;
  const why = plain ? (back?.freeText ?? l.settled?.reason)?.trim() : undefined;
  if (back) return `no longer asks him: its sender took it back${why ? ` ("${quoted(why, 200)}")` : ''}`;
  if (why) return `no longer asks him: it was closed ("${quoted(why, 200)}")`;
  return `no longer asks him: it was closed${l.archivedReason === 'task_completed' ? ', since the task that sent it is complete' : ''}`;
}

/** One note: its two envelope attributes and its words. */
interface Note { from: string; note: string; body: string }
/** How the letter may be told to this task: `told` false: not what it says; `plain` false: by its id alone (a stranger's words, read there inside the frame for them); `who`: the task that answered in his place. */
interface Telling { told: boolean; plain: boolean; who: string }

const readIt = (id: string): string => `human_inbox_get {"id":"${id}"}`;

/** What the answers say, in one line; one that is only a picture has no words to bring. */
function said(id: string, label: string, answers: readonly LetterAnswer[], { told, plain }: Telling): string {
  if (!told) return 'What the answer says may not be told to this task.';
  const { words, cut } = wordsOf(answers.filter((a) => a.text.trim()).map((a) => ({ at: new Date(a.at).toISOString(), text: a.text })));
  const picture = answers.some((a) => a.picture);
  if (plain && !words && picture) return `${label} is an attachment with no words: read it there, ${readIt(id)}.`;
  if (!plain || !words) return `Read the answer there: ${readIt(id)}.`;
  return `${label}: "${words}"${cut ? ` (the start is cut: ${readIt(id)} reads the whole)` : ''}${picture ? ` An attachment came with it: ${readIt(id)}.` : ''}`;
}

/**
 * How it was answered. His own words are his whoever else wrote there. An answer a task gave in his
 * place is told as that task's, with the words of his it quotes and what it never decides, as the
 * letter's own sender reads it (letter-ops.ts buildLetterDeliveryText). `again`: he answered it himself
 * after this task was told such an answer; only an option he picked replaces the task's, words he wrote
 * there stand beside it.
 */
function answeredNote(id: string, l: LetterRecord, t: Telling, again: boolean): Note {
  const from = 'Walnut: your decision was answered';
  const place = named(id, l, t.plain);
  const answers = letterAnswers(l);
  const his = answers.filter((a) => !a.by);
  const by = answers.filter((a) => a.by).at(-1)?.by;
  const theirs = by ? answers.filter((a) => a.by?.sessionId === by.sessionId) : [];
  if (by && !his.length) {
    const quote = t.plain && theirs.map((a) => a.by!.userWords?.trim()).filter(Boolean).at(-1);
    return {
      from, note: 'a task answered the letter you pointed at in his place',
      body: [
        `${t.who}, not he himself, answered the ${place}, which you said asks your decision.`,
        said(id, 'Its answer', theirs, t),
        ...(quote ? [`His words, as it quotes them: "${quoted(quote, 400)}"`] : []),
        `If it decides yours, act on it, except ${ONLY_USER_STEP}, which still needs his own answer: ask him that as a new decision.`,
      ].join('\n'),
    };
  }
  if (again && (!l.answered || l.answered.by)) {
    return {
      from, note: 'he wrote on the letter you pointed at too',
      body: [
        `A task answered the ${place}, which you said asks your decision, in his place, as you were told. He has since written there too. Where the two differ, his own words count.`,
        said(id, 'What he wrote', his, t),
        'If it decides yours, act on it and do not ask him again. If you still need him, ask it as a new decision.',
      ].join('\n'),
    };
  }
  const first = again ? 'He has now answered' : 'He answered';
  return {
    from, note: again ? 'he answered the letter you pointed at himself' : 'the letter you pointed at was answered',
    body: [
      `${first} the ${place}, which you said asks your decision.${again ? ' This replaces the answer a task gave there in his place, which you were told.' : ''}`,
      said(id, 'The answer', his, t),
      ...(!again && theirs.length && t.plain ? [`${t.who} answered there in his place too. ${said(id, 'Its answer', theirs, t)} Where the two differ, his own words count.`] : []),
      'If it decides yours, act on it and do not ask him again. If you still need him, ask it as a new decision.',
    ].join('\n'),
  };
}

function noteOf(id: string, l: LetterRecord | null, end: LetterEnd, t: Telling): Note {
  if (end.how === 'answered' && l) return answeredNote(id, l, t, false);
  return {
    from: 'Walnut: the letter you pointed at has ended', note: 'it no longer asks your decision',
    body: [
      `The ${named(id, l, t.plain)}, which you said asks your decision, ${letterEndWords(l, end, t.plain)}.`,
      l?.credentialAsk ? TRY_AGAIN : 'If you still need the decision, ask him yourself, as a new one.',
    ].join('\n'),
  };
}

/** A sign-in letter mostly ends because the sign-in was renewed: the step itself says whether it was. */
const TRY_AGAIN = 'Try your step again. If it still fails and you need him, ask it yourself as a new decision.';

/** How the letter, and the task that answered it in his place, may be told to `task`. */
async function tellingOf(task: Task, l: LetterRecord | null, all: readonly Task[]): Promise<Telling> {
  const told = !l || await mayPointAt(task, l, all);
  const plain = told && !(l && letterOutsideSource(l));
  const by = l ? letterAnswers(l).filter((a) => a.by).at(-1)?.by : undefined;
  const byName = l && by && plain && (!by.taskId || await mayPointAt(task, { ...l, taskRefs: [by.taskId] }, all));
  return { told, plain, who: byName ? `The task "${quoted(by.name || by.taskId || 'unnamed', 80)}"${by.taskId ? ` (${by.taskId})` : ''}` : 'Another task' };
}

/** Its own letter's answer is on its way to its session already (letter-ops.ts). */
function bringsItItself(task: Task, l: LetterRecord): boolean {
  const last = l.thread.filter((t) => t.from === 'human').at(-1)?.delivery?.status;
  return l.sender.taskId === task.id && (last === 'queued' || last === 'deferred' || last === 'pending');
}

/** The letter of `ref` as it ended, or null: it asks him still, or it could not be read. */
async function endedLetter(ref: DecisionPointer): Promise<{ l: LetterRecord | null; end: LetterEnd } | null> {
  const lettersOf = await readPointedLetters([ref]);
  const l = lettersOf(ref.letter!);
  const end = l === undefined ? null : letterEnd(l, ref, lettersOf.proper);
  return end ? { l: l!, end } : null;
}

export async function tellLetterEnded(taskId: string): Promise<boolean> {
  const { getTask, taskStoreSnapshot } = await import('../task-manager.js');
  const task = await getTask(taskId).catch(() => null);
  const ref = task?.status_report?.decision_owner;
  if (!task || !ref || ref.told_at || finished(task) || task.plugin_only) return false;
  const letter = ref.letter ?? await letterOfEndedCard(task, ref);
  const read = letter ? await endedLetter({ ...ref, letter }) : null;
  if (!letter || !read) return false;
  const place = ref.letter ?? ref.thread!;
  const { l, end } = read;
  const all = await taskStoreSnapshot();
  const to = await sessionToTell(task, all);
  // With no words of his to bring, a turn that runs is left to end: it may write a report without this pointer.
  if (!to || (end.how !== 'answered' && to.inTurn)) return false;
  const telling = await tellingOf(task, l, all);
  const { markCardAnswerTold } = await import('./report-set.js');
  const toldAt = new Date().toISOString();
  // Marked first: two passes never send two notes.
  if (!(await markCardAnswerTold(taskId, place, toldAt))) return false;
  if (end.how === 'answered' && l && bringsItItself(task, l)) return false;
  if (!(await sendPointerNote(task, to.sid, noteOf(letter, l, end, telling), { letterId: letter, end: end.how }))) {
    await markCardAnswerTold(taskId, place, toldAt, true);
    return false;
  }
  // An answer a task gave in his place is his to change: his own is brought too, once.
  if (end.how === 'answered' && l && hisAnswerAt(l) === undefined) {
    await followLetter(taskId, letter, true);
    // He may have answered while this note was on its way.
    void tellHisAnswers(letter).catch(() => {});
  }
  return true;
}

const finished = (t: Task): boolean => t.phase === 'COMPLETE' || t.status === 'done';

/** How many letters a task follows: the newest told. */
const FOLLOWS_MAX = 10;
/** Have `taskId` follow the letter, or no more, under the task's lock. False: it stood so already. */
async function followLetter(taskId: string, letter: string, on: boolean): Promise<boolean> {
  const { updateTaskRaw } = await import('../task-manager.js');
  return (await updateTaskRaw(taskId, (cur) => {
    const kept = cur.letter_follows ?? [];
    if (kept.includes(letter) === on) return null;
    return { letter_follows: on ? [...kept, letter].slice(-FOLLOWS_MAX) : kept.filter((id) => id !== letter) };
  }, { push: false, source: 'card-answered' })).changed;
}

async function tellHisAnswer(task: Task, id: string, all: readonly Task[]): Promise<boolean> {
  const l = finished(task) ? null : (await readPointedLetters([{ letter: id }]))(id);
  if (l === undefined || (l && !withdrawn(l) && hisAnswerAt(l) === undefined)) return false;
  // Taken back by its sender after a task answered in his place: he never answered, and never will there.
  if (!l || withdrawn(l) || bringsItItself(task, l)) { await followLetter(task.id, id, false); return false; }
  const to = await sessionToTell(task, all);
  if (!to) return false;
  const telling = await tellingOf(task, l, all);
  // Marked first, as every note here: it follows the letter no more.
  if (!(await followLetter(task.id, id, false))) return false;
  if (await sendPointerNote(task, to.sid, answeredNote(id, l, telling, true), { letterId: id, end: 'answered', again: true })) return true;
  await followLetter(task.id, id, true);
  return false;
}

/**
 * He answered himself a letter whose answer, given by a task in his place, was told to the tasks that
 * follow it (Task.letter_follows): each is told his, once, whether or not it still holds the pointer.
 * `only`: that letter changed (user-status-sync.ts); none: the clock's pass. The tasks told now.
 */
export async function tellHisAnswers(only?: string): Promise<string[]> {
  const { taskStoreSnapshot } = await import('../task-manager.js');
  const all = await taskStoreSnapshot();
  const told: string[] = [];
  for (const task of all) {
    for (const id of task.letter_follows ?? []) {
      if (only && id !== only) continue;
      try {
        if (await tellHisAnswer(task, id, all)) told.push(task.id);
      } catch (err) {
        log.task.warn('letter ends: a followed letter was not read', { taskId: task.id, letterId: id, error: err instanceof Error ? err.message : String(err) });
      }
    }
  }
  return told;
}

/**
 * The clock's pass: every task whose letter ended and was not told (a send that failed, no session, a
 * restart, or a turn that ran then), and a letter that narrowed to other machines, which no event
 * says; then his own answers where a task's was told. The tasks told now. Reads the inbox only when a task points at a letter or follows one.
 */
export async function runLetterEnds(): Promise<string[]> {
  const { taskStoreSnapshot } = await import('../task-manager.js');
  const told: string[] = [];
  for (const t of await taskStoreSnapshot()) {
    const ref = t.status_report?.decision_owner;
    // A pointer to a card counts once its own ask is on him again: that card may be the sign-in card, over.
    if (!ref || ref.told_at || !(ref.letter || (ref.thread && t.user_status?.state === 'needs'))) continue;
    try {
      if (await tellLetterEnded(t.id)) told.push(t.id);
    } catch (err) {
      log.task.warn('letter ends: a pointed letter was not read', { taskId: t.id, letterId: ref.letter ?? null, error: err instanceof Error ? err.message : String(err) });
    }
  }
  told.push(...await tellHisAnswers());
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
