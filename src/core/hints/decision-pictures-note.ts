/**
 * The note on his words with pictures that a thread's open decision did not take as its answer
 * (org/follow-up-answer.ts: on the companion's relay and the drains the pictures are on the session's
 * host, which a letter's turn cannot name, so such a send stays a follow-up). Without it the letter
 * stays asking and the node is never told why (2026-12-04 review, S9).
 *
 * Not a registry hint: no trigger decides it and no client may ask for it; one fact does, on one
 * message. On the relay it rides that message as a block Walnut composed (hint-send.ts
 * upstreamBlocks); on a drain, where the words are in the session already, it is a quiet note.
 * About 300 bytes, only on a picture send from a thread whose letter or Board choice is open.
 */
import { renderHintBlock } from './hint-format.js';
import { voiceReplyBlock } from '../sessions/voice-reply.js';

export const DECISION_PICTURES_HINT = 'decision-pictures';

/** The note's words (English: the models read them); `decision` names it ("your letter lt-..."). */
export function decisionPicturesText(decision: string): string {
  return `His message carries pictures, which stay on this session's host, so Walnut did not take it as the answer to ${decision}: `
    + `read what he wrote and sent, then settle ${decision} from it yourself, or ask him one specific question on its thread.`;
}

/** The block that rides his message on the relay. */
export function decisionPicturesBlock(decision: string): string {
  return renderHintBlock(DECISION_PICTURES_HINT, decisionPicturesText(decision));
}

/**
 * His relayed message with the block: before a trailing voice-reply block, which stays last because it
 * overrides the output style for that reply (docs/reference/message-hints.md; 2026-12-04 review, N1).
 */
export function withDecisionPicturesBlock(message: string, decision: string): string {
  const block = decisionPicturesBlock(decision);
  const voice = voiceReplyBlock();
  const at = message.lastIndexOf(voice);
  return at >= 0 && !message.slice(at + voice.length).trim()
    ? `${message.slice(0, at)}${block}\n\n${message.slice(at)}`
    : `${message}\n\n${block}`;
}
