/**
 * A task may leave its decision to an open letter that already asks the user (`same_as: lt-...`):
 * which letter it may name, whether that letter still asks him, and how it ended. decision-owner.ts
 * binds and resolves this pointer with every other; letter-answered.ts tells the task its end.
 *
 * 2026-12-24: Walnut's own letter asked the user to sign in again, and hours later a task stopped by
 * the same expired sign-in named "another place" at its turn's end. A letter could not be named, so
 * the same ask went on his Needs you a second time.
 *
 * A sign-in letter and the card that shows it (human-inbox/sign-in-card.ts) are one place: the letter's
 * id is the one a task is offered and stores, the card's is another name for it, and while the card
 * stands the letter asks him now. The card is named itself only where a letter of it cannot be: one for
 * another machine, or of work this task may not be told of.
 *
 * Read from the letter's fields alone, never from its words or the ask's.
 */
import { credentialScopes, signInAskedNow, signInAskOpen } from '../human-inbox/credential-ask.js';
import { letterOriginLine, letterOriginOf } from '../human-inbox/letter-origin.js';
import { letterOutsideSource } from '../human-inbox/letter-outside.js';
import type { LetterAnsweredBy, LetterRecord } from '../human-inbox/types.js';
import { awaitsUserDecision, decisionAnswered, userWroteBack } from '../human-inbox/open-decision.js';
import { LETTER_ID_SRC } from '../../lib/letter-id-shape.js';
import { asksHim } from '../org/ask-alike.js';
import { hisRepliesSince, type DecisionPointer, type PointedAsk } from '../org/card-pointer.js';
import type { OrgThread } from '../org/threads-model.js';
import { tasksByIdOf } from '../tasks-by-id.js';
import type { Task } from '../types.js';

const LETTER_ID = new RegExp(`^${LETTER_ID_SRC}$`);
/** What a session named, when it is a letter's id. */
export const letterIdOf = (named: string | undefined): string | undefined => {
  const id = named?.trim().toLowerCase();
  return id && LETTER_ID.test(id) ? id : undefined;
};

/**
 * A letter by id; null: there is no such letter; undefined: it was not read. `proper`: the proper name
 * of each machine, where a letter spells the one a pointer waits for in another way: the inbox writes a
 * letter's machine again under its proper name (store.ts lockedScope), and a machine can get another.
 */
export interface LettersOf { (id: string): LetterRecord | null | undefined; proper?: ReadonlyMap<string, string> }

/** It asks him for a sign-in still: one seen renewed is done, though a letter that is not Walnut's own stays open (types.ts signInDoneAt). */
const asksSignIn = (l: LetterRecord): boolean => signInAskOpen(l) && !l.settled && !l.signInDoneAt;
/** The one rule for "this letter still asks him", by the inbox's own two: an open decision, or an open sign-in ask of any letter type. */
export const letterStillAsks = (l: LetterRecord): boolean => awaitsUserDecision(l) || asksSignIn(l);

/**
 * How a letter a task left its decision to ended. `other_host`: it is open, and asks no more for the
 * sign-in of the machine this task waits for (store.ts narrowSignIn, which announces nothing).
 * `signed_in`: he did the sign-in this task waits for; the letter may be open, and ask another decision.
 */
export type LetterEnd = { how: 'answered'; at: number } | { how: 'closed' | 'other_host' | 'gone' | 'signed_in' };

type Turn = LetterRecord['thread'][number];
/** The turns that answer a letter, his own and those of a task in his place (`by`). */
const answerTurns = (l: LetterRecord): Turn[] => l.thread.filter((t) => t.from === 'human' && t.delivery?.status !== 'failed');

/** The sender took its question back: stored as an answer with no `by` (store.ts WITHDRAWN_ACTION_ID), and no word of his. */
export const withdrawn = (l: LetterRecord): boolean => l.answered?.actionId === 'withdrawn';

/** When he answered it himself: the option he picked, else his first words. Undefined: at most a task did, in his place, or its sender took it back. */
export const hisAnswerAt = (l: LetterRecord): number | undefined =>
  (l.answered && !l.answered.by && !withdrawn(l) ? l.answered.at : userWroteBack(l) ? answerTurns(l).find((t) => !t.by)?.at : undefined);

/** One answer on a letter: `by`: the task that gave it in his place; `picture`: it came with one. */
export interface LetterAnswer { at: number; text: string; by?: LetterAnsweredBy; picture?: true }

/** What answers it, oldest first: the option picked and the words written since, and his own words from before a task picked in his place. */
export function letterAnswers(l: LetterRecord): LetterAnswer[] {
  const picked = l.answered;
  const pick = picked && l.thread.find((t) => t.from === 'human' && t.at === picked.at);
  const one = (at: number, text: string, by: LetterAnsweredBy | undefined, images: readonly string[] | undefined): LetterAnswer =>
    ({ at, text, ...(by ? { by } : {}), ...(images?.length ? { picture: true as const } : {}) });
  return [
    ...(picked ? [one(picked.at, picked.freeText ? `${picked.label}: ${picked.freeText}` : picked.label, picked.by, pick?.images)] : []),
    ...answerTurns(l).filter((t) => !picked || t.at > picked.at || (picked.by && !t.by && userWroteBack(l))).map((t) => one(t.at, t.text, t.by, t.images)),
  ].sort((a, b) => a.at - b.at);
}

/** `ref`: the pointer to it. Null: it asks him still. Pure. */
export function letterEnd(l: LetterRecord | null, ref: DecisionPointer, proper?: LettersOf['proper']): LetterEnd | null {
  if (!l) return { how: 'gone' };
  // The sender's own withdrawal is stored as an answer (store.ts WITHDRAWN_ACTION_ID): no word of his.
  if (withdrawn(l)) return { how: 'closed' };
  if (decisionAnswered(l)) return { how: 'answered', at: hisAnswerAt(l) ?? letterAnswers(l)[0]?.at ?? 0 };
  // A pointer that names a machine, or the sign-in card, waits for the sign-in and for nothing else the letter asks.
  if (l.signInDoneAt && (ref.machine || ref.thread)) return { how: 'signed_in' };
  if (!letterStillAsks(l)) return { how: 'closed' };
  const name = (host: string) => proper?.get(host) ?? host;
  if (ref.machine && l.credentialAsk && !credentialScopes(l.credentialAsk).some((s) => name(s.host) === name(ref.machine!))) return { how: 'other_host' };
  return null;
}

const originOf = (l: LetterRecord) => l.origin ?? letterOriginOf(l, false);

/** The letter's name for a status line. Words from outside (letter-outside.ts), or of a session whose matter nobody can say, are never copied onto a task. */
export function letterTitle(l: LetterRecord): string {
  if (originOf(l).kind === 'session') return 'from a session with no task';
  return letterOutsideSource(l) ? `from ${letterOriginLine(originOf(l), 60)}` : l.subject.replace(/\s+/g, ' ').trim();
}

/**
 * Where a pointer to a letter stands: held while the letter asks him, answered once he answered it,
 * else nothing, and the task's own ask is on him again. One already told of an end never holds again,
 * though the letter is opened again: nothing would tell it the next end. An answer a task gave in his
 * place that he changed since is still an answer (letter-answered.ts tellHisAnswers brings his). Pure.
 */
export function letterPointed(ref: DecisionPointer, lettersOf: LettersOf | undefined): PointedAsk | undefined {
  const l = lettersOf?.(ref.letter!);
  const end = l === undefined ? null : letterEnd(l, ref, lettersOf?.proper);
  const held = { id: ref.letter!, title: l ? letterTitle(l) : `the letter ${ref.letter}`, ask: '', elsewhere: true as const, letter: true as const };
  const told = ref.told_at ? Date.parse(ref.told_at) : undefined;
  if (end?.how === 'answered') {
    const changed = told !== undefined && end.at > told;
    return changed && !l!.thread.some((t) => t.from === 'human' && t.by && t.at <= told) ? undefined : { ...held, answered: true };
  }
  return end || told !== undefined ? undefined : held;
}

/** The letters `refs` name, from the inbox's shared open list; one that left it is read by itself. */
export async function readPointedLetters(refs: Iterable<{ letter?: string; machine?: string }>): Promise<LettersOf> {
  const named = [...refs];
  const wanted = [...new Set(named.flatMap((r) => r.letter ?? []))];
  if (!wanted.length) return () => undefined;
  const { getLetter, openLettersShared } = await import('../human-inbox/store.js');
  const open = await openLettersShared();
  const read = new Map<string, LetterRecord | null>();
  for (const id of wanted) {
    const l = open.find((x) => x.id === id) ?? await getLetter(id, { deferBodies: true }).catch(() => undefined);
    // A read of the inbox that failed gives an empty list and no letter: not known to be gone.
    if (l || (l === null && open.length)) read.set(id, l);
  }
  // The machines' proper names, looked up only where the spelling alone does not match.
  const hosts = new Set<string>();
  for (const { letter, machine } of named) {
    const ask = letter ? read.get(letter)?.credentialAsk : undefined;
    const there = ask && machine ? credentialScopes(ask).map((s) => s.host) : [];
    if (there.length && !there.includes(machine!)) for (const h of [machine!, ...there]) hosts.add(h);
  }
  const holder = hosts.size ? await holderOf() : undefined;
  const proper = new Map(await Promise.all([...hosts].map(async (h) => [h, await holder!(h)] as const)));
  return Object.assign((id: string) => read.get(id), { proper });
}

/** Why a letter is no pointer for this task. */
export type LetterRefusal = 'letter_unknown' | 'letter_not_told' | 'letter_ended' | 'letter_asks_nothing' | 'letter_other_host' | 'letter_old_round';

export const LETTER_REFUSALS: Readonly<Record<LetterRefusal, (id: string) => string>> = {
  letter_unknown: (id) => `There is no letter ${id} in his inbox.`,
  letter_not_told: (id) => `Letter ${id} is not one this task may point at.`,
  letter_ended: (id) => `Letter ${id} is closed or answered: it asks him nothing now.`,
  letter_asks_nothing: (id) => `Letter ${id} asks him no decision and no sign-in.`,
  letter_other_host: (id) => `Letter ${id} asks him to sign in on another machine, which will not unblock this one.`,
  letter_old_round: (id) => `Letter ${id} asked for that sign-in too long ago: nothing brings it up to him again.`,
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

/** The sign-in cards before him now, by each letter they show. */
async function cardsByLetter(): Promise<ReadonlyMap<string, OrgThread>> {
  const { shows, standingSignInCards } = await import('../human-inbox/sign-in-card.js');
  return new Map((await standingSignInCards().catch(() => [])).flatMap((t) => shows(t).map((id) => [id, t] as const)));
}

/** The letters the sign-in card `cardId` shows him now, in its order (the oldest first); none: it is no such card, or it asks him nothing. */
export const lettersOnCard = async (cardId: string): Promise<string[]> => [...await cardsByLetter()].filter(([, t]) => t.id === cardId).map(([id]) => id);

/**
 * Whether a sign-in letter asks for the sign-in of `mine` now: in the round that goes on, or while a
 * card shows it to him (`onCard`). An open letter alone does not prove that (sign-in-round.ts): he read
 * one weeks ago, and nothing brings it up again.
 */
async function asksSignInOf(l: LetterRecord, mine: string, onCard: boolean): Promise<'now' | 'long_ago' | 'never'> {
  const holder = await holderOf();
  let asks: 'long_ago' | 'never' = 'never';
  for (const { host } of credentialScopes(l.credentialAsk!)) {
    if (await holder(host) !== mine) continue;
    if (onCard || signInAskedNow(l, host, Date.now())) return 'now';
    asks = 'long_ago';
  }
  return asks;
}

/**
 * Whether `task` may be told of the letter: Walnut's or a plugin's own, or another task's, and every
 * task it is from or names within the privacy rule (ask-repeat.ts privacyAllows). Never a letter of a
 * script or of a session with no task: nobody can say whose matter it is, unless the main agent's
 * sign-in card shows it (`onCard`), where it is the user's own sign-in, told without its words (letterTitle).
 */
export async function mayPointAt(task: Task, l: LetterRecord, all: readonly Task[], onCard = false): Promise<boolean> {
  const { kind } = originOf(l);
  if (!onCard && (kind === 'script' || kind === 'session')) return false;
  const tasks = [...new Set([...(l.sender.taskId ? [l.sender.taskId] : []), ...(l.taskRefs ?? [])])].filter((id) => id !== task.id);
  if (!tasks.length) return true;
  const [{ privacyAllows }, { getStoreProjects }] = await Promise.all([import('../ask-repeat.js'), import('../task-manager.js')]);
  return privacyAllows(task, { tasks }, tasksByIdOf(all), await getStoreProjects());
}

/**
 * The letter `id` as `task` may point at it now, with the machine the task waits for while the letter
 * asks for a sign-in; or why not. `sessionId`: the task's session, whose machine that is.
 */
export async function letterFor(task: Task, id: string, sessionId: string | undefined, all: readonly Task[]): Promise<{ machine?: string } | { why: LetterRefusal }> {
  const l = (await readPointedLetters([{ letter: id }]))(id);
  if (!l) return { why: 'letter_unknown' };
  const onCard = !!l.credentialAsk && (await cardsByLetter()).has(id);
  if (!(await mayPointAt(task, l, all, onCard))) return { why: 'letter_not_told' };
  if (!letterStillAsks(l)) return { why: l.archived || l.settled || decisionAnswered(l) ? 'letter_ended' : 'letter_asks_nothing' };
  if (!asksSignIn(l)) return {};
  const machine = await machineOf(sessionId);
  const asks = await asksSignInOf(l, machine, onCard);
  return asks === 'now' ? { machine } : { why: asks === 'never' ? 'letter_other_host' : 'letter_old_round' };
}

/** A letter a task may name. `words`: what it asks, in words this task may read; `card`: the sign-in card that shows it. */
export interface NamedLetter { letter: LetterRecord; signIn: boolean; words: string; card?: OrgThread }
/** How many letters a list names. */
const NAMED_MAX = 3;

/**
 * The letters a list of the places that ask him names for `task` (its status question, and the write
 * check: same-ask-tree.ts signInAsksOf), so its answer can: the open sign-in letters for the machine of
 * its session, and the one it points at already, whose wait no round ends. None open: nothing more is read.
 */
export async function lettersToName(task: Task, all: readonly Task[]): Promise<NamedLetter[]> {
  const { openLettersShared } = await import('../human-inbox/store.js');
  const ref = task.status_report?.state === 'needs' ? task.status_report.decision_owner : undefined;
  const asking = (await openLettersShared()).filter((l) => asksSignIn(l) || (l.id === ref?.letter && !letterEnd(l, ref)));
  if (!asking.length) return [];
  const [mine, cards] = await Promise.all([machineOf(task.session_id), cardsByLetter()]);
  const out: NamedLetter[] = [];
  for (const letter of asking) {
    if (out.length >= NAMED_MAX) break;
    const card = cards.get(letter.id);
    const signIn = asksSignIn(letter);
    if (signIn) {
      const asks = await asksSignInOf(letter, mine, !!card);
      if (asks === 'never' || (asks === 'long_ago' && (letter.id !== ref?.letter || ref.told_at))) continue;
    }
    if (!(await mayPointAt(task, letter, all, !!card))) continue;
    // Walnut's own words where the letter's may not be told: they say which machine.
    const words = card && (originOf(letter).kind === 'session' || letterOutsideSource(letter)) ? card.title : letterTitle(letter);
    out.push({ letter, signIn, words, ...(card ? { card } : {}) });
  }
  return out;
}

/** Whether a list that names letters for `task` (lettersToName) names each letter the sign-in card `card` shows: only then may it leave that card out. */
export async function signInLettersNamed(task: Task, card: OrgThread, all: readonly Task[]): Promise<boolean> {
  const { shows } = await import('../human-inbox/sign-in-card.js');
  const named = new Set((await lettersToName(task, all)).map((n) => n.letter.id));
  return shows(card).every((id) => named.has(id));
}

/**
 * The letter whose end is the end of a pointer to the sign-in card (one stored before 2026-12-25, or one
 * to a card whose letters this task cannot name): of those the card showed, the one for this task's
 * machine, else the first. Undefined while the card asks him, once he wrote on it (that note is
 * card-answered.ts's), and for any other card.
 */
export async function letterOfEndedCard(task: Task, ref: DecisionPointer): Promise<string | undefined> {
  const [{ threadHolder }, { isSignInCard, shows }] = await Promise.all([import('../org/threads-store.js'), import('../human-inbox/sign-in-card.js')]);
  const card = ref.thread ? (await threadHolder(ref.taskId, ref.thread).catch(() => null))?.thread : undefined;
  if (!card || !isSignInCard(card) || asksHim(card) || hisRepliesSince(card, ref).length) return undefined;
  return (await lettersShown(task, card)).mine[0]?.id ?? shows(card)[0];
}

/** The letters the sign-in card `card` showed last (undefined: one not read), and those of them for the sign-in of this task's machine. */
async function lettersShown(task: Task, card: OrgThread): Promise<{ all: Array<LetterRecord | null | undefined>; mine: LetterRecord[] }> {
  const { shows } = await import('../human-inbox/sign-in-card.js');
  const lettersOf = await readPointedLetters(shows(card).map((letter) => ({ letter })));
  const machine = await machineOf(task.session_id);
  const all = shows(card).map(lettersOf);
  const mine: LetterRecord[] = [];
  for (const l of all) if (l?.credentialAsk && await asksSignInOf(l, machine, true) === 'now') mine.push(l);
  return { all, mine };
}

/**
 * How the sign-in card `card`, which asks him no more, ended for `task`, by the records of its letters:
 * `signed_in`: he did the sign-in of this task's machine; `none_asks`: no letter of it asks for one;
 * `unknown`: one still does (its card was closed or switched off), or was not read. Null: another card.
 */
export async function signInCardOver(task: Task, card: OrgThread): Promise<'signed_in' | 'none_asks' | 'unknown' | null> {
  if (!(await import('../human-inbox/sign-in-card.js')).isSignInCard(card)) return null;
  const { all, mine } = await lettersShown(task, card);
  if (mine.length && mine.every((l) => l.signInDoneAt)) return 'signed_in';
  return all.every((l) => l === null || (l && !asksSignIn(l))) ? 'none_asks' : 'unknown';
}
