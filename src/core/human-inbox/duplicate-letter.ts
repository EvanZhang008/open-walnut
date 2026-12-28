/**
 * One sender, one letter per question.
 *
 * 2026-11-02 (the org review): a lead sent the user the same decision letter three times in 47
 * seconds and another twice, two of them one second apart, and later posted the same reply in a
 * thread twice. Every copy buzzed the phone. So, for a session's letter (a sender task or session,
 * never an external or a plugin sender):
 *  - a second letter with the same subject inside DUPLICATE_WINDOW_MS is refused (409
 *    `duplicate_letter`) with the first one named, unless `resend_reason` says why it goes again.
 *    The store checks again under its write lock, so two sends at once cannot both pass;
 *  - a decision letter sent while another of the sender's is unanswered goes out with a hint naming
 *    that one. Whether both ask one thing is the sender's to say: until 2026-12-28 a likeness of the
 *    two subjects said it (as it said when two replies were one), and it misread both ways;
 *  - a thread reply word for word the sender's latest one there, inside the window, is refused (409
 *    `duplicate_reply`). Only the route and the relay ask for that check: Walnut's own folds into a
 *    thread (away-thread.ts) are not a session repeating itself.
 * Pure functions; the callers read the store.
 */
import type { LetterRecord, LetterSender } from './letter-types.js';
import { awaitsUserDecision } from './open-decision.js';

/** A repeat inside this window is a duplicate, not a new question. */
export const DUPLICATE_WINDOW_MS = 10 * 60_000;
/** A deliberate resend says why in at least this many characters. */
export const RESEND_REASON_MIN = 10;

/** Who sent it, for this check: its task, else its session; null for external and plugin senders. */
export function senderKey(sender: Pick<LetterSender, 'sessionId' | 'taskId' | 'pluginId'> | undefined): string | null {
  if (!sender || sender.pluginId) return null;
  if (sender.taskId) return `task:${sender.taskId}`;
  const sid = (sender.sessionId ?? '').trim();
  return sid && sid !== 'external' ? `session:${sid}` : null;
}

/** Trimmed, case-folded, one space between words, no trailing punctuation (full-width too). */
export function normalizeText(value: unknown): string {
  return String(value ?? '').normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim().replace(/[\s\p{P}\p{S}]+$/u, '');
}

/** The sender's letter with the same subject sent inside the window, newest first, or null. */
export function findDuplicateLetter(
  input: { subject: string; sender: LetterSender },
  letters: readonly LetterRecord[],
  nowMs: number,
): LetterRecord | null {
  const key = senderKey(input.sender);
  if (!key) return null;
  const subject = normalizeText(input.subject);
  if (!subject) return null;
  let hit: LetterRecord | null = null;
  for (const l of letters) {
    if (senderKey(l.sender) !== key || nowMs - l.createdAt > DUPLICATE_WINDOW_MS) continue;
    // A letter its sender withdrew, or one settled as needed no more, may be sent again.
    if (l.settled || l.answered?.actionId === 'withdrawn') continue;
    if (normalizeText(l.subject) !== subject) continue;
    if (!hit || l.createdAt > hit.createdAt) hit = l;
  }
  return hit;
}

/** The sender's decision letters still waiting for his answer, newest first. */
export function findOpenAsks(sender: LetterSender, letters: readonly LetterRecord[]): LetterRecord[] {
  const key = senderKey(sender);
  return key ? letters.filter((l) => senderKey(l.sender) === key && awaitsUserDecision(l)).sort((a, b) => b.createdAt - a.createdAt) : [];
}

/** The letter's latest agent turn when `text` repeats it inside the window, or null. */
export function findDuplicateReply(
  letter: Pick<LetterRecord, 'thread'>,
  text: string,
  nowMs: number,
): { at: number; text: string } | null {
  const last = [...letter.thread].reverse().find((t) => t.from === 'agent');
  if (!last || nowMs - last.at > DUPLICATE_WINDOW_MS || !normalizeText(text)) return null;
  return normalizeText(text) === normalizeText(last.text) ? { at: last.at, text: last.text } : null;
}

/** The resend reason as given (one line), or '' when absent or too short to count. */
export function resendReasonOf(input: { resendReason?: unknown; resend_reason?: unknown }): string {
  const raw = input.resendReason ?? input.resend_reason;
  const reason = typeof raw === 'string' ? raw.replace(/\s+/g, ' ').trim() : '';
  return reason.length >= RESEND_REASON_MIN ? reason : '';
}

const ago = (ms: number) => (ms < 60_000 ? `${Math.max(1, Math.round(ms / 1000))} s` : `${Math.round(ms / 60_000)} min`);

/** The refusal's words: which letter, and what to do instead. */
export function duplicateLetterMessage(first: Pick<LetterRecord, 'id' | 'subject' | 'createdAt' | 'answered'>, nowMs: number): string {
  return `Not sent: this task sent the user the letter "${first.subject}" (${first.id}) ${ago(nowMs - first.createdAt)} ago, `
    + 'with the same subject, and every letter buzzes their phone. '
    + (first.answered
      ? 'The user already answered it: read the answer (human_inbox_get) and go on. '
      : `To add to it, reply in its thread (human_inbox_reply with letter "${first.id}"); otherwise wait for the answer. `)
    + `Send it again only if it must be a new letter, with resend_reason: one line (at least ${RESEND_REASON_MIN} characters) saying why.`;
}

/** The refusal's words for a reply posted twice. */
export function duplicateReplyMessage(letterId: string, at: number, nowMs: number): string {
  return `Not sent: you posted this same reply in letter ${letterId} ${ago(nowMs - at)} ago. `
    + 'The user has it; wait for their answer, or reply with something new.';
}

/** What the send of a decision letter answers when another one of the sender still waits for him. */
export interface OpenAskHint {
  letterId: string;
  subject: string;
  sentAt: string;
  hint: string;
}

/** How many open letters the hint names. */
const OPEN_ASKS_NAMED = 5;

/** `open`: findOpenAsks, at least one. The fields name the newest; the hint names them all, up to OPEN_ASKS_NAMED. */
export function openAskHint([open, ...more]: ReadonlyArray<Pick<LetterRecord, 'id' | 'subject' | 'createdAt'>>): OpenAskHint {
  const sentAt = new Date(open.createdAt).toISOString();
  return {
    letterId: open.id,
    subject: open.subject,
    sentAt,
    hint: `Still unanswered from this task: ${[open, ...more].slice(0, OPEN_ASKS_NAMED).map((l) => `"${l.subject}" (${l.id})`).join(', ')}${more.length >= OPEN_ASKS_NAMED ? ` and ${more.length + 1 - OPEN_ASKS_NAMED} more` : ''}. `
      + 'One that asks what the new letter asks: settle it (human_inbox_mark settled), else he answers twice. Another question stays open.',
  };
}
