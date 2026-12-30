/**
 * The one gate between a router and the person's inbox. Seen on 2026-11-21: a row of
 * "For you: ..." letters for a bill, a form, a beta invitation, a password reset and two
 * login codes. The mail is already in the person's mailbox, so a router letter that repeats it
 * is noise.
 *
 * So a router's for_user decision sends a letter only as a question card: something only he can do,
 * with a deadline, that he will not see anywhere else, put to him as one question with options (the
 * first is the router's pick). The router writes each of those as a field, and this gate checks that
 * they are filled, never what kind of mail the words sound like: which mail deserves a card is the
 * router's judgement (decision-rules.ts tells it: never a code, a bill, a promotion). Anything else
 * stays in Mail: the item is recorded not routed with the reason, and the mail is never marked read
 * or archived for it (that tidy is for pure noise only).
 *
 * service.ts routeItem calls this before any letter; tests/core/router-person-gate.test.ts keeps
 * every letter path of the router and the mail intake behind it.
 */
import { choiceCountHolds } from '../ask-choice-count.js';

export interface PersonOption { label: string; description?: string }

export interface PersonLetterInput {
  /** The day by which only the person can act (YYYY-MM-DD). */
  deadline?: string;
  /** Why only the person can do it, and why it reaches them nowhere else. */
  onlyPerson?: string;
  /** The one question put to them. */
  ask?: string;
  /** One to four answers, the router's pick first. */
  options?: PersonOption[];
}

export interface PersonCard {
  ask: string;
  deadline: string;
  onlyPerson: string;
  options: PersonOption[];
}

export type PersonLetterVerdict =
  | { send: true; card: PersonCard }
  | { send: false; why: string };

/** Why a letter is withheld, on the item's line ("Left in Mail, no letter (<words>)"). */
const NOT_A_CARD = 'no deadline, reason only the person can act, or question with options';

const DAY = 24 * 60 * 60 * 1000;
/** How far ahead a deadline may be: anything later is not urgent enough to interrupt for. */
export const PERSON_DEADLINE_MAX_DAYS = 60;
/** A router's question card offers one to four answers (one alone when it has one answer). */
export const ROUTER_OPTIONS_MAX = 4;

/** A YYYY-MM-DD deadline from today to PERSON_DEADLINE_MAX_DAYS ahead, or undefined. */
export function validDeadline(value: string | undefined, now = Date.now()): string | undefined {
  const day = value?.trim();
  if (!day || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return undefined;
  const at = Date.parse(`${day}T23:59:59Z`);
  if (!Number.isFinite(at) || at < now || at > now + PERSON_DEADLINE_MAX_DAYS * DAY) return undefined;
  return day;
}

/** Whether a router's for_user decision may become a letter: every field of the card is filled. */
export function personLetterVerdict(input: PersonLetterInput, now = Date.now()): PersonLetterVerdict {
  const deadline = validDeadline(input.deadline, now);
  const onlyPerson = input.onlyPerson?.replace(/\s+/g, ' ').trim() ?? '';
  const ask = input.ask?.replace(/\s+/g, ' ').trim() ?? '';
  const options = (input.options ?? [])
    .map((one) => ({ label: one.label?.replace(/\s+/g, ' ').trim() ?? '', ...(one.description?.trim() ? { description: one.description.trim().slice(0, 300) } : {}) }))
    .filter((one) => one.label);
  if (!deadline || !onlyPerson || !ask || !choiceCountHolds(options.length, ROUTER_OPTIONS_MAX)) {
    return { send: false, why: NOT_A_CARD };
  }
  return { send: true, card: { ask, deadline, onlyPerson: onlyPerson.slice(0, 500), options: options.map((one) => ({ ...one, label: one.label.slice(0, 60) })) } };
}

/** The words in front of a withheld item's reason. */
export function withheldPrefix(why: string): string {
  return `Left in Mail, no letter (${why}): `;
}
