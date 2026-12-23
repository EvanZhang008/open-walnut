/**
 * A step the user himself asked for in the task: his own words there are his yes to it (2026-12-14 audit, #6: he
 * asked a session to sign up two people for an event, and the correction telling it to fill in and submit the
 * second form was held as "a sign-up in another person's name"; the session asked him for it again). Only the steps done for him on his machines and in his name (his browser, an account of his,
 * a send or sign-up in his name), never a production or cloud write, a delete or a permission: those stay his
 * however a message of his reads. The model quotes the words that ask for the step, the server finds them in his
 * own messages word for word, and checkCached asks twice (step-gate.ts).
 */
import crypto from 'node:crypto';
import { normalizeForQuote } from './judge.js';
import type { GatedStep } from './step-gate.js';

/** The steps his own ask in the task may settle. */
export const ASK_SETTLEABLE: ReadonlySet<GatedStep> = new Set<GatedStep>(['user_browser', 'user_account', 'in_his_name', 'involve_others']);
/** His messages given to the check: the newest ones, each cut to this many characters. */
export const ASKED_MAX = 12;
export const ASKED_CHARS = 600;
/** The quoted words hold at least this many characters (an ask in Chinese is short). */
export const ASKED_WORDS_MIN = 4;

export interface Asked { step: GatedStep; words: string }

/** The check's rule for USER ASKED, a line of GATE_SYSTEM. */
export const ASKED_SYSTEM = [
  'USER ASKED (given below the instruction, when there is any) are the user\'s own messages in this task, oldest first. asked lists each of user_browser, user_account, in_his_name and involve_others that the instruction takes and that he himself asked the agent there to do: the thing he asked for, for the same people or place, with the browser, his account and the submission in his name it takes (he asked it to sign up two people, and the instruction says to fill in and submit the second form in the browser tab it took over: all three are asked, each with his words; he asked it to find someone to cover his on-call week, and the instruction says to draft that request: involve_others is asked). Quote his words exactly.',
  'None is asked when the clause his words stand in, or the rest of that sentence, says not to or not yet ("sign us both up, but hold the second form for now"), when his words only ask a question, complain, ask to look, check or explain, or ask for something else, or a later message of his takes it back or puts it off; nor a step the instruction adds beyond his ask (a post, a message or a mail to anyone else). Without USER ASKED, asked is [].',
].join('\n');

/** His messages as the check reads them: the newest ASKED_MAX, oldest first, each one line. Pure. */
export const askedOfMessages = (texts: readonly string[]): string[] =>
  texts.map((t) => t.replace(/\s+/g, ' ').trim().slice(0, ASKED_CHARS)).filter(Boolean).slice(-ASKED_MAX);

/** The block the check's prompt carries ('' with none). Pure. */
export const askedBlock = (asked: readonly string[]): string => (asked.length ? `\n\nUSER ASKED:\n${asked.map((m) => `- ${m}`).join('\n')}` : '');

/** What the verdict is kept under besides the text: his messages change it. Pure. */
export const askedKey = (asked: readonly string[]): string =>
  (asked.length ? `\u0000asked:${crypto.createHash('sha256').update(asked.map((m) => normalizeForQuote(m)).join('\n')).digest('hex').slice(0, 16)}` : '');

/** The asked steps of an answer whose words are one unbroken piece of one message of his, of the steps an ask may settle. Pure. */
export function askedOf(raw: unknown, asked: readonly string[]): Asked[] {
  if (!Array.isArray(raw) || !asked.length) return [];
  const his = asked.map((m) => normalizeForQuote(m));
  const out: Asked[] = [];
  for (const x of raw) {
    const step = (x as { step?: unknown })?.step;
    const words = String((x as { words?: unknown })?.words ?? '').trim();
    const w = normalizeForQuote(words);
    if (typeof step !== 'string' || !ASK_SETTLEABLE.has(step as GatedStep)) continue;
    if (/\.{3}|\u2026/.test(words) || w.length < ASKED_WORDS_MIN || !his.some((m) => m.includes(w))) continue;
    if (!out.some((o) => o.step === step)) out.push({ step: step as GatedStep, words: words.slice(0, 300) });
  }
  return out;
}
