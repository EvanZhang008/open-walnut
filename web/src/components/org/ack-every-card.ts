/**
 * The reader of threads_ack_every_card (2026-12-15, the user's read rule: every card he has not seen
 * has Acknowledge, whatever the thread's state; it marks seen only what the card shows, never closes
 * the thread or changes its state). The pure card models (thread-card-ack.ts, thread-card-actions.ts,
 * thread-fold-default.ts) read it here; the page hands in its flags (ack-every-card-switch.ts), a test
 * its own. Off by default: every model reads as before.
 */
let on: () => boolean = () => false;

/** Where the page (or a test) hands in the switch. */
export function setAckEveryCard(fn: () => boolean): void {
  on = fn;
}

/** threads_ack_every_card is in force. */
export const ackEveryCard = (): boolean => on();
