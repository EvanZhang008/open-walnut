/**
 * The blocks a sender upstream composes into a person's message before it relays it (the companion,
 * for a phone send while the Mac is away or over the relay): voice mode's `voice-reply` and the
 * `sent-from` block (sessions/sent-from.ts). Every receiver keeps exactly these as Walnut's and
 * reads the rest as his words (hints/hint-send.ts upstreamBlocks, hints/hint-format.ts splitHinted).
 */
import { composeHinted } from '../hints/hint-format.js';
import { allSentFromBlocks, sentFromBlock, type SentFrom } from './sent-from.js';
import { voiceReplyBlock } from './voice-reply.js';

/** Every block an upstream sender may compose into a person's message. */
export function upstreamPersonBlocks(): string[] {
  return [voiceReplyBlock(), ...allSentFromBlocks()];
}

/**
 * A person's message as an upstream sender relays it: escaped, then the `sent-from` block, then voice
 * mode's block last (it overrides the output style for that reply). A slash command stays byte-exact.
 */
export function composeUpstream(message: string, opts: { voice: boolean; from: SentFrom | null }): string {
  if (message.startsWith('/')) return message;
  const from = opts.from && opts.voice ? { ...opts.from, input: 'voice' as const } : opts.from;
  const after = [...(from ? [sentFromBlock(from)] : []), ...(opts.voice ? [voiceReplyBlock()] : [])];
  // Nothing to add: the text goes as it is, as it went before (the receiver escapes it).
  return after.length ? composeHinted(message, { before: [], after }) : message;
}
