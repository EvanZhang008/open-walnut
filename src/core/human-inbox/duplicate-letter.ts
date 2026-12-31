/**
 * One send, one letter.
 *
 * A session can send the same letter, or post the same thread reply, more than once in quick
 * succession, and every copy notifies the phone. So, for a session's letter (a sender task or
 * session, never an external or a plugin sender) that carries no id of its own (a host's journal op
 * has one, `createdByOp`):
 *  - the very letter again within seconds is one send tried twice (core/send-retry.ts) and is refused (409
 *    `duplicate_letter`) with the first one named, unless `resend_reason` says why it goes again. The
 *    store checks under its write lock, so two sends at once cannot both pass. The same subject with
 *    other words, or later, is another letter: each host's "Sign in needed" reaches him;
 *  - a decision letter sent while another of the sender's is unanswered goes out with a hint naming
 *    that one: whether both ask one thing is the sender's to say;
 *  - a thread reply with the bytes of the sender's latest one there, seconds later, is refused (409
 *    `duplicate_reply`). Only the route and the relay ask for that check: Walnut's own folds into a
 *    thread (away-thread.ts) are not a session repeating itself.
 * Pure functions; the callers read the store.
 */
import type { LetterRecord, LetterSender } from './letter-types.js';
import { isRetryOf } from '../send-retry.js';
import { awaitsUserDecision } from './open-decision.js';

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

/** What tells one letter from another here: its subject, its kind, its first words and its body, by a hash of the whole of it. */
type LetterWords = Pick<LetterRecord, 'subject' | 'type' | 'textPreview' | 'bodyBytes' | 'sender'>;
const bytesOf = (l: LetterWords, body?: string): string => JSON.stringify([l.subject, l.type, l.textPreview, l.bodyBytes, body]);

/**
 * The letter of the same sender that `input` is a second try of, newest first, or null. `body`: the hash of the
 * body of `input`, and what is known of a stored one's (none, after a restart: that letter is taken as another).
 */
export function findDuplicateLetter(
  input: LetterWords, letters: readonly LetterRecord[], nowMs: number, body?: { own: string; of: (l: LetterRecord) => string | undefined },
): LetterRecord | null {
  const key = senderKey(input.sender);
  if (!key) return null;
  const again = { text: bytesOf(input, body?.own), at: nowMs };
  let hit: LetterRecord | null = null;
  for (const l of letters) {
    if (senderKey(l.sender) !== key || !isRetryOf(again, { text: bytesOf(l, body?.of(l)), at: l.createdAt })) continue;
    // A letter its sender withdrew, or one settled as needed no more, may be sent again.
    if (l.settled || l.answered?.actionId === 'withdrawn') continue;
    if (!hit || l.createdAt > hit.createdAt) hit = l;
  }
  return hit;
}

/** The sender's decision letters still waiting for the user's answer, newest first. */
export function findOpenAsks(sender: LetterSender, letters: readonly LetterRecord[]): LetterRecord[] {
  const key = senderKey(sender);
  return key ? letters.filter((l) => senderKey(l.sender) === key && awaitsUserDecision(l)).sort((a, b) => b.createdAt - a.createdAt) : [];
}

/** The thread's last turn when it is an agent's and this one is a second try of it, or null. */
export function findDuplicateReply(
  letter: Pick<LetterRecord, 'thread'>,
  reply: { text: string; bodyBytes?: number; body?: string },
  nowMs: number,
  bodyOf: (file: string) => string | undefined = () => undefined,
): { at: number; text: string } | null {
  // His words came in between: whatever the reply says, it answers them.
  const last = letter.thread.at(-1);
  if (last?.from !== 'agent' || last.bodyBytes !== reply.bodyBytes || (reply.body && (!last.bodyFile || bodyOf(last.bodyFile) !== reply.body))) return null;
  return isRetryOf({ text: reply.text, at: nowMs }, last) ? { at: last.at, text: last.text } : null;
}

/** The resend reason as given (one line), or '' when absent. */
export function resendReasonOf(input: { resendReason?: unknown; resend_reason?: unknown }): string {
  const raw = input.resendReason ?? input.resend_reason;
  return typeof raw === 'string' ? raw.replace(/\s+/g, ' ').trim() : '';
}

const ago = (ms: number) => (ms < 60_000 ? `${Math.max(1, Math.round(ms / 1000))} s` : `${Math.round(ms / 60_000)} min`);

/** The refusal's words: which letter, and what to do instead. */
export function duplicateLetterMessage(first: Pick<LetterRecord, 'id' | 'subject' | 'createdAt' | 'answered'>, nowMs: number): string {
  return `Not sent: this task sent the user the letter "${first.subject}" (${first.id}) ${ago(nowMs - first.createdAt)} ago, `
    + 'with the same words, and every letter buzzes their phone. '
    + (first.answered
      ? 'The user already answered it: read the answer (human_inbox_get) and go on. '
      : `To add to it, reply in its thread (human_inbox_reply with letter "${first.id}"); otherwise wait for the answer. `)
    + `Send it again only if it must be a new letter, with resend_reason: one line saying why.`;
}

/** The refusal's words for a reply posted twice. */
export function duplicateReplyMessage(letterId: string, at: number, nowMs: number): string {
  return `Not sent: you posted this same reply in letter ${letterId} ${ago(nowMs - at)} ago. `
    + 'The user has it; wait for their answer, or reply with something new.';
}

/** What the send of a decision letter answers when another one of the sender still waits for the user. */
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
