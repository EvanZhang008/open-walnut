/**
 * The switch of the experiment `threads_holding_ack` (experimental.ts): holding words he can read
 * (thread-answer-facts.ts readableWords) are read like an answer, with their own Acknowledge. In
 * force only while threads_card_boxes is on and the reply is the card (reply-is-card-switch.ts
 * replyIsCardNow): the boxes draw it, and only the reply as the card writes holding words.
 *
 * The moment it came on for this install is recorded in config.yaml beside the switch
 * (`experimental_on.threads_holding_ack`, an ISO time): written by the status sync on the config read
 * that finds it in force with no moment (the write that turned it on, or a server that starts with it
 * on and none recorded), taken off when it is no longer in force, so turning it off and on again
 * moves the moment forward. It lives in the config, so it survives a restart and syncs with the
 * setting; readers ask the value the sync keeps in memory, never the file. Holding words filed before
 * it read as read (thread-answer-facts.ts heldBeforeSwitch). No store import here.
 */
import { experimentCache } from '../experimental-cache.js';
import { replyIsCardNow, replyIsCardOn } from './reply-is-card-switch.js';
import { setHoldingAckRead } from './thread-answer-facts.js';

/** The experiment's id, the key of its moment in config.yaml `experimental_on`. */
export const HOLDING_ACK_ID = 'threads_holding_ack';

const flag = experimentCache(HOLDING_ACK_ID);
const boxes = experimentCache('threads_card_boxes');
let since: string | undefined;

/** In force, as last read: the experiment, the boxes, and the reply as the card. */
export const holdingAckNow = (): boolean => flag.now() && boxes.now() && replyIsCardNow();

/**
 * The moment to keep, and what config.yaml should say, from the switch as now read (`inForce`) and the
 * moment recorded there: a recorded moment while in force stays (`write` undefined); in force with none
 * (or one that does not parse) records `now`; not in force with one recorded takes it off (`write`
 * null). Pure.
 */
export function holdingAckMoment(inForce: boolean, recorded: string | undefined, now: string): { since: string | undefined; write?: string | null } {
  if (!inForce) return recorded !== undefined ? { since: undefined, write: null } : { since: undefined };
  if (recorded !== undefined && Number.isFinite(Date.parse(recorded))) return { since: recorded };
  return { since: now, write: now };
}

/** Both experiments as the status sync read them, and the moment it keeps (holdingAckMoment). */
export function setHoldingAck(on: boolean, boxed: boolean, moment?: string): void {
  flag.set(on);
  boxes.set(boxed);
  since = holdingAckNow() ? moment : undefined;
}

/** The moment the switch came on, while it is in force (thread-answer-facts.ts holdingAckRead). */
export const holdingAckSince = (): string | undefined => (holdingAckNow() ? since : undefined);
setHoldingAckRead(holdingAckSince);

/**
 * At boot, before the server answers a route (web/server.ts): the switches it needs read from the
 * config now (each experiment cache's own read, the reply-is-card three included) and the moment
 * recorded there, so the first read of a card already agrees with the page's (which follows the
 * moment). No write here: the status sync's first read records a missing moment.
 */
export async function readHoldingAckAtBoot(readConfig: () => Promise<{ experimental_on?: Record<string, string> }>): Promise<void> {
  const [on, boxed, , config] = await Promise.all([flag.on(), boxes.on(), replyIsCardOn(), readConfig()]);
  setHoldingAck(on, boxed);
  setHoldingAck(on, boxed, holdingAckMoment(holdingAckNow(), config.experimental_on?.[HOLDING_ACK_ID], new Date().toISOString()).since);
}

/** Tests only: back to the boot state. */
export function forgetHoldingAck(): void {
  flag.forget();
  boxes.forget();
  since = undefined;
}
