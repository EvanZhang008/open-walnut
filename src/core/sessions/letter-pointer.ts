/**
 * A task may leave its decision to an open letter that already asks the user (`same_as: lt-...`):
 * which letter it may name, whether that letter still asks him, and how it ended. decision-owner.ts
 * binds and resolves this pointer with every other; letter-answered.ts tells the task its end.
 *
 * 2026-12-24: Walnut's own letter asked the user to sign in again, and hours later a task stopped by
 * the same expired sign-in named "another place" at its turn's end. A letter could not be named, so
 * the same ask went on his Needs you a second time.
 *
 * Read from the letter's fields alone, never from its words or the ask's.
 */
import { credentialScopes, signInAskOpen } from '../human-inbox/credential-ask.js';
import { letterOriginLine, letterOriginOf } from '../human-inbox/letter-origin.js';
import { letterOutsideSource } from '../human-inbox/letter-outside.js';
import type { LetterRecord } from '../human-inbox/types.js';
import { awaitsUserDecision, decisionAnswered } from '../human-inbox/open-decision.js';
import { LETTER_ID_SRC } from '../../lib/letter-id-shape.js';
import type { DecisionPointer, PointedAsk } from '../org/card-pointer.js';
import { tasksByIdOf } from '../tasks-by-id.js';
import type { Task } from '../types.js';

const LETTER_ID = new RegExp(`^${LETTER_ID_SRC}$`);
/** What a session named, when it is a letter's id. */
export const letterIdOf = (named: string | undefined): string | undefined => {
  const id = named?.trim().toLowerCase();
  return id && LETTER_ID.test(id) ? id : undefined;
};

/** A letter by id; null: there is no such letter; undefined: it was not read. */
export type LettersOf = (id: string) => LetterRecord | null | undefined;

/** The one rule for "this letter still asks him", by the inbox's own two: an open decision, or an open sign-in ask of any letter type. */
export const letterStillAsks = (l: LetterRecord): boolean => awaitsUserDecision(l) || (signInAskOpen(l) && !l.settled);

/**
 * How a letter a task left its decision to ended. `other_host`: it is open, and asks no more for the
 * sign-in of the machine this task waits for (store.ts narrowSignIn, which announces nothing).
 */
export type LetterEnd = { how: 'answered'; at: number } | { how: 'closed' | 'other_host' | 'gone' };

/** `ref`: the pointer to it. Null: it asks him still. Pure. */
export function letterEnd(l: LetterRecord | null, ref: DecisionPointer): LetterEnd | null {
  if (!l) return { how: 'gone' };
  // The sender's own withdrawal is stored as an answer (store.ts WITHDRAWN_ACTION_ID): no word of his.
  if (l.answered?.actionId === 'withdrawn') return { how: 'closed' };
  if (decisionAnswered(l)) return { how: 'answered', at: l.answered?.at ?? l.thread.find((t) => t.from === 'human' && t.delivery?.status !== 'failed')?.at ?? 0 };
  if (!letterStillAsks(l)) return { how: 'closed' };
  if (ref.machine && l.credentialAsk && !credentialScopes(l.credentialAsk).some((s) => s.host === ref.machine)) return { how: 'other_host' };
  return null;
}

/** The letter's name for a status line. Words from outside (letter-outside.ts) are never copied onto a task. */
export function letterTitle(l: LetterRecord): string {
  return letterOutsideSource(l) ? `from ${letterOriginLine(l.origin ?? letterOriginOf(l, false), 60)}` : l.subject.replace(/\s+/g, ' ').trim();
}

/**
 * Where a pointer to a letter stands: held while the letter asks him, answered once he answered it,
 * else nothing, and the task's own ask is on him again. One already told of an end never holds again,
 * though the letter is opened again: nothing would tell it the next end. Pure.
 */
export function letterPointed(ref: DecisionPointer, lettersOf: LettersOf | undefined): PointedAsk | undefined {
  const l = lettersOf?.(ref.letter!);
  const end = l === undefined ? null : letterEnd(l, ref);
  if (end ? end.how !== 'answered' || (!!ref.told_at && end.at > Date.parse(ref.told_at)) : !!ref.told_at) return undefined;
  return { id: ref.letter!, title: l ? letterTitle(l) : `the letter ${ref.letter}`, ask: '', elsewhere: true, letter: true, ...(end ? { answered: true } : {}) };
}

/** The pointed letters `ids`, from the inbox's shared open list; one that left it is read by itself. */
export async function readPointedLetters(ids: Iterable<string>): Promise<LettersOf> {
  const wanted = [...new Set(ids)];
  if (!wanted.length) return () => undefined;
  const { getLetter, openLettersShared } = await import('../human-inbox/store.js');
  const open = await openLettersShared();
  const read = new Map<string, LetterRecord | null>();
  for (const id of wanted) {
    const l = open.find((x) => x.id === id) ?? await getLetter(id, { deferBodies: true }).catch(() => undefined);
    // A read of the inbox that failed gives an empty list and no letter: not known to be gone.
    if (l || (l === null && open.length)) read.set(id, l);
  }
  return (id) => read.get(id);
}

/** Why a letter is no pointer for this task. */
export type LetterRefusal = 'letter_unknown' | 'letter_not_told' | 'letter_ended' | 'letter_asks_nothing' | 'letter_other_host';

export const LETTER_REFUSALS: Readonly<Record<LetterRefusal, (id: string) => string>> = {
  letter_unknown: (id) => `There is no letter ${id} in his inbox.`,
  letter_not_told: (id) => `Letter ${id} is not one this task may point at.`,
  letter_ended: (id) => `Letter ${id} is closed or answered: it asks him nothing now.`,
  letter_asks_nothing: (id) => `Letter ${id} asks him no decision and no sign-in.`,
  letter_other_host: (id) => `Letter ${id} asks him to sign in on another machine, which will not unblock this one.`,
};

/** The host name a sign-in on `host` is asked under (hosts/credential-host.ts). */
const holderOf = async (): Promise<(host: string) => Promise<string>> => (await (await import('../human-inbox/credential-ask.js')).credentialAskContext()).canonical;

/** The machine `sessionId` runs on, as a sign-in ask names it. */
async function machineOf(sessionId: string | undefined): Promise<string> {
  const { getSessionByClaudeId } = await import('../session-tracker.js');
  const rec = sessionId ? await getSessionByClaudeId(sessionId).catch(() => null) : null;
  const { execHostOf } = await import('./session-row-owner.js');
  return (await holderOf())((rec && execHostOf(rec)) || '__local__');
}

/** The machine of a sign-in letter that is `mine`, as the letter writes it: undefined when it names others only. */
async function machineIn(l: LetterRecord, mine: string): Promise<string | undefined> {
  const holder = await holderOf();
  for (const s of credentialScopes(l.credentialAsk!)) if (await holder(s.host) === mine) return s.host;
  return undefined;
}

/**
 * Whether `task` may be told of the letter: Walnut's or a plugin's own, or another task's, and every
 * task it is from or names within the privacy rule (ask-repeat.ts privacyAllows). Never a letter of a
 * script or of a session with no task: nobody can say whose matter it is.
 */
export async function mayPointAt(task: Task, l: LetterRecord, all: readonly Task[]): Promise<boolean> {
  const kind = (l.origin ?? letterOriginOf(l, false)).kind;
  if (kind === 'script' || kind === 'session') return false;
  const tasks = [...new Set([...(l.sender.taskId ? [l.sender.taskId] : []), ...(l.taskRefs ?? [])])].filter((id) => id !== task.id);
  if (!tasks.length) return true;
  const [{ privacyAllows }, { getStoreProjects }] = await Promise.all([import('../ask-repeat.js'), import('../task-manager.js')]);
  return privacyAllows(task, { tasks }, tasksByIdOf(all), await getStoreProjects());
}

/**
 * The letter `id` as `task` may point at it now, with the machine the task waits for when the letter
 * asks for a sign-in; or why not. `sessionId`: the task's session, whose machine that is.
 */
export async function letterFor(task: Task, id: string, sessionId: string | undefined, all: readonly Task[]): Promise<{ machine?: string } | { why: LetterRefusal }> {
  const l = (await readPointedLetters([id]))(id);
  if (!l) return { why: 'letter_unknown' };
  if (!(await mayPointAt(task, l, all))) return { why: 'letter_not_told' };
  if (!letterStillAsks(l)) return { why: l.archived || l.settled || decisionAnswered(l) ? 'letter_ended' : 'letter_asks_nothing' };
  if (!l.credentialAsk) return {};
  const machine = await machineIn(l, await machineOf(sessionId));
  return machine ? { machine } : { why: 'letter_other_host' };
}

/**
 * The letters a task's status question names, so its answer can: the open sign-in letters for the
 * machine of its session, and the one it points at already. None open: nothing more is read.
 */
export async function lettersToName(task: Task, all: readonly Task[]): Promise<Array<{ letter: LetterRecord; signIn: boolean }>> {
  const { openLettersShared } = await import('../human-inbox/store.js');
  const held = task.status_report?.state === 'needs' ? task.status_report.decision_owner?.letter : undefined;
  const asking = (await openLettersShared()).filter((l) => letterStillAsks(l) && (!!l.credentialAsk || l.id === held));
  if (!asking.length) return [];
  const mine = await machineOf(task.session_id);
  const out: Array<{ letter: LetterRecord; signIn: boolean }> = [];
  for (const letter of asking) {
    if (letter.credentialAsk && !(await machineIn(letter, mine))) continue;
    if (await mayPointAt(task, letter, all)) out.push({ letter, signIn: !!letter.credentialAsk });
  }
  return out;
}
