/**
 * Which keys a Threads card shows, by where it stands (2026-12-01, the user, on a Working card with
 * Acknowledge: "if it is imporgress why it has ack? it shoudl only has follow up right, why ack, it
 * is already wip"). Acknowledge means "I have read the result": only a card whose result is in (its
 * state answered: To review, Done, or one he snoozed) has it. A card still on its way (Pending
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
 *   To review / Done (answered)   Acknowledge, Follow up
 *   Closed                        Reopen
 */
export interface CardKeysInput { closed?: unknown; state: string }

/**
 * Acknowledge is on this card: open, and its result is in or it waits on him (a needs card shows
 * the key only where its ask row is off: the caller draws no key row for it otherwise). A letter's
 * card answers in its letter's row (the caller). Every other state is work on its way: none.
 */
export function showsAcknowledge(t: CardKeysInput): boolean {
  return !t.closed && (t.state === 'answered' || t.state === 'needs');
}
