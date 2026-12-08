/**
 * The switch of the experiment `threads_holding_ack` (experimental.ts): holding words he can read
 * (thread-answer-facts.ts readableWords) are read like an answer, with their own Acknowledge. In
 * force only while threads_card_boxes is on and the reply is the card (reply-is-card-switch.ts
 * replyIsCardNow): the boxes draw it, and only the reply as the card writes holding words. The
 * status sync sets both values on every config change (user-status-sync.ts). No store import here.
 */
import { experimentCache } from '../experimental-cache.js';
import { replyIsCardNow } from './reply-is-card-switch.js';
import { setHoldingAckRead } from './thread-answer-facts.js';

const flag = experimentCache('threads_holding_ack');
const boxes = experimentCache('threads_card_boxes');

/** Both experiments as the status sync read them. */
export function setHoldingAck(on: boolean, boxed: boolean): void {
  flag.set(on);
  boxes.set(boxed);
}

/** In force, as last read: the experiment, the boxes, and the reply as the card. */
export const holdingAckNow = (): boolean => flag.now() && boxes.now() && replyIsCardNow();
setHoldingAckRead(holdingAckNow);

/** Tests only: back to the boot state. */
export function forgetHoldingAck(): void {
  flag.forget();
  boxes.forget();
}
