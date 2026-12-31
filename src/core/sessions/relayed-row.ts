/**
 * A person's message the companion relayed (providers/daemon-connection.ts enqueueRelayedMessage)
 * whose words answered a decision (org/follow-up-answer.ts): what the decision delivers in their
 * place (a letter's reply frame, a Board choice's prompt) is the row the relay's id names. That row
 * takes the id's relay fate in the same write (relay-fates.ts, as the relay's own row does), so a
 * replay of the id is deduped by the ledger and the companion never delivers it another way; and it
 * keeps the phone's stop fence when it goes into the session the phone sent to.
 */
export interface RelayedAs {
  /** The relay's own id (qm-mobile-...): the row's id. */
  messageId: string;
  /** The session the phone sent to. */
  sessionId: string;
  /** The stop fence the phone saw for that session. */
  stopFence: string | null;
  /** When they sent it (ms, this server's clock), for one that waited for this server (phase.ts sentAt). */
  sentAt?: number;
}

/**
 * The queue options a row carrying `r` into session `sid` takes (none without a relay). `relayComposed`: the
 * row's text was made from his words, the edited ones when he edited them (asReworded), so they never replace it.
 */
export function relayedRowOpts(r: RelayedAs | undefined, sid: string): { relayTaken?: true; relayComposed?: true; stopFence?: string | null; sentAt?: number } {
  if (!r) return {};
  return { relayTaken: true, relayComposed: true, ...(r.sessionId === sid ? { stopFence: r.stopFence } : {}), ...(r.sentAt !== undefined ? { sentAt: r.sentAt } : {}) };
}
