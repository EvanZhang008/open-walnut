/**
 * Which keys a Threads card shows, by where it stands. A card whose work is still in progress has
 * no result to acknowledge, so it needs only Follow up.
 * Acknowledge means "I have read the result": only a card whose result is in (its
 * state answered: the user's to read, Done, or snoozed) has it. A card still on its way (Pending
 * triage, Working, Waiting, the AI deciding after an Acknowledge) has only Follow up; one waiting on
 * the user's decision answers in its own ask row (its options, its box, Snooze; with threads_one_card off,
 * the card as before: Acknowledge and Follow up); a closed one has Reopen.
 * Every card keeps its quiet tools (Snooze, the watch eye). Pure.
 *
 *   where it stands               keys
 *   Pending triage                Follow up
 *   Working, Waiting              Follow up
 *   Acknowledged (AI deciding)    Follow up
 *   Needs you                     its answer row: options or box, Snooze (one card off: Acknowledge, Follow up)
 *   Needs you, to read (answered)             Acknowledge, Follow up
 *   Done, nothing unread on it               Follow up (thread-card-ack.ts doneAndRead)
 *   Closed                        Reopen
 *
 * threads_reply_is_card (U1): an unread answer drawn as its own entry
 * reads on its own in every open state (entryAcks), its key beside that answer. The card's own
 * Acknowledge (and "Acknowledge all · N") stays only on a card whose result is in: a card still at
 * work has nothing to acknowledge as a whole, so it keeps Follow up alone among the card's keys.
 */
import { ackEveryCard } from './ack-every-card';

export interface CardKeysInput { closed?: unknown; state: string }

/**
 * Acknowledge is on this card: open, and its result is in or it waits on the user (a needs card shows
 * the key only where its ask row is off: the caller draws no key row for it otherwise). A letter's
 * card answers in its letter's row (the caller). Every other state is work on its way: none.
 */
export function showsAcknowledge(t: CardKeysInput): boolean {
  return !t.closed && (t.state === 'answered' || t.state === 'needs');
}

/**
 * Each entry of an open card has its own Acknowledge (threads_reply_is_card, U1) unless the card's
 * own key reads it alone: several entries, a decision waiting on the user, a question on holding words
 * beside it, or a card still at work (no Acknowledge of its own). With threads_ack_every_card in
 * force a closed card's too (ack-every-card.ts): its unread words are the user's to mark seen.
 * Pure but for the switch.
 */
export function entryAcks(t: CardKeysInput, x: { entries: number; holding: number; needs: boolean }): boolean {
  return (!t.closed || ackEveryCard()) && (x.entries > 1 || x.needs || x.holding > 0 || !showsAcknowledge(t));
}

