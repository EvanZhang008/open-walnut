/** The id of a message of the node. In a file of its own: what writes one (merge-message.ts) is read by modules threads-model.ts imports. */
import crypto from 'node:crypto';

/**
 * The id of a message of the node (a reply, its first post): opaque, never its number
 * (thread-message-numbers.ts). From `seed` (the write and the message's place in it) when given, so
 * a write's step run again (the database may) gives the same ids; else random.
 */
export function newReplyId(seed?: string): string {
  return `rp-${seed === undefined ? crypto.randomBytes(6).toString('hex') : crypto.createHash('sha256').update(seed).digest('hex').slice(0, 12)}`;
}
