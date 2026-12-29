/**
 * The blocks a person's relayed message may carry before its receiver adds its own hints: voice
 * mode's `voice-reply` (the companion composes it into a voice send) and the `sent-from` block (a
 * line the queue's net already marked, read again by a receiver). Every receiver keeps exactly these
 * as Walnut's and reads the rest as his words (hints/hint-send.ts upstreamBlocks, hint-format.ts
 * splitHinted). The companion never composes `sent-from` into the words: an older Mac or host would
 * show it as his text; it names the app in the relay frame instead (cloud-session-send.ts).
 */
import { allSentFromBlocks } from './sent-from.js';
import { voiceReplyBlocks } from './voice-reply.js';
import { escapeHintTags, splitHinted } from '../hints/hint-format.js';

/** Every block an upstream sender may compose into a person's message. */
export function upstreamPersonBlocks(): string[] {
  return [...voiceReplyBlocks(), ...allSentFromBlocks()];
}

/**
 * A person's words as a send that skips the leader's queue delivers them: any hint tag they typed or
 * pasted is made inert, as that queue does, so nobody's text can pass for a block Walnut wrote. Words
 * that carry only the blocks above were composed, and so escaped, already; a slash command stays exact.
 */
export function personWordsOut(text: string): string {
  return text.trimStart().startsWith('/') || splitHinted(text, upstreamPersonBlocks()) ? text : escapeHintTags(text);
}
