/**
 * Which keys a Threads card shows, by where it stands (2026-12-01, the user, on a Working card with
 * Acknowledge: "if it is imporgress why it has ack? it shoudl only has follow up right, why ack, it
 * is already wip"). Acknowledge means "I have read the result": only a card whose result is in (its
 * state answered: For your information, Done, or one he snoozed) has it. A card still on its way (Pending
 * triage, Working, Waiting, the AI deciding after his Acknowledge) has only Follow up; one waiting on
 * his decision answers in its own ask row (its options, its box, Snooze; with threads_one_card off,
 * the card as before: Acknowledge and Follow up); a closed one has Reopen.
 * Every card keeps its quiet tools (Snooze, the watch eye). Pure.
 *
 *   where it stands               keys
 *   Pending triage                Follow up
 *   Working, Waiting              Follow up
 *   Acknowledged (AI deciding)    Follow up
 *   Needs you                     its answer row: options or box, Snooze (one card off: Acknowledge, Follow up)
 *   For your information / Done (answered)   Acknowledge, Follow up
 *   Closed                        Reopen
 *
 * threads_reply_is_card (UI fixes after the proof, U1): an unread answer drawn as its own entry
 * reads on its own in every open state (entryAcks), its key beside that answer. The card's own
 * Acknowledge (and "Acknowledge all · N") stays only on a card whose result is in, as the user set
 * it: a card still at work keeps Follow up alone among the card's keys.
 */
import { ackEveryCard } from './ack-every-card';

export interface CardKeysInput { closed?: unknown; state: string }

/**
 * Acknowledge is on this card: open, and its result is in or it waits on him (a needs card shows
 * the key only where its ask row is off: the caller draws no key row for it otherwise). A letter's
 * card answers in its letter's row (the caller). Every other state is work on its way: none.
 */
export function showsAcknowledge(t: CardKeysInput): boolean {
  return !t.closed && (t.state === 'answered' || t.state === 'needs');
}

/**
 * Each entry of an open card has its own Acknowledge (threads_reply_is_card, U1) unless the card's
 * own key reads it alone: several entries, a decision waiting on him, a question on holding words
 * beside it, or a card still at work (no Acknowledge of its own). With threads_ack_every_card in
 * force a closed card's too (ack-every-card.ts): its words he has not read are his to mark seen.
 * Pure but for the switch.
 */
export function entryAcks(t: CardKeysInput, x: { entries: number; holding: number; needs: boolean }): boolean {
  return (!t.closed || ackEveryCard()) && (x.entries > 1 || x.needs || x.holding > 0 || !showsAcknowledge(t));
}

/**
 * A reply card's own Acknowledge on the new Threads screen (threads_request_view): its result is in
 * for its request (an answer or an update, never holding words or a decision, which only a choice
 * answers), he has not read it, and the thread is open. A request has a status of its own, so this
 * reads the reply, never the thread's state: one thread can hold a request Done and one still at work
 * (the design of 2026-12-08: each reply card has its own Acknowledge). Pure.
 */
export function replyAcks(t: Pick<CardKeysInput, 'closed'>, reply: { kind: string; unread: boolean }): boolean {
  return !t.closed && (reply.kind === 'answer' || reply.kind === 'update') && reply.unread;
}
