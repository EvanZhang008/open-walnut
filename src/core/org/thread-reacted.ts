/**
 * When he last wrote to a node, on any of its threads: his newest message (lastUserAt), and his newest
 * one that reads what came before it (lastReactionAt: not one filed as reading nothing, thread-view.ts
 * readsWhatCameBefore), the receipt reactedSince reads. Pure.
 */
import type { ThreadsFile } from './threads-model.js';
import { readAfter } from './thread-view.js';
import { readsNothing } from './reads-nothing.js';

/** The newest of the user's messages to this node, any thread (every one he sends is filed). */
export function lastUserAt(file: ThreadsFile): string | null {
  let last: string | null = null;
  for (const t of file.threads) for (const m of t.messages) if (!last || m.at > last) last = m.at;
  return last;
}

/**
 * He wrote to the node after the node's `word` (a reply, an ok, a follow-up), late enough to have
 * read it (thread-view.ts readAfter): what was said before may be known. A message filed as reading
 * nothing (readsNothing, read only with threads_reply_is_card in force) is no receipt here either.
 */
export function reactedSince(file: ThreadsFile, word: { at: string; text?: string }): boolean {
  return readAfter(word, lastReactionAt(file));
}

/**
 * lastUserAt without the messages filed as reading nothing (reads-nothing.ts readsNothing): node-wide,
 * so a Follow up typed on one card, its own thread's receipt (readsNothingOnItsThread), is none here.
 */
export function lastReactionAt(file: ThreadsFile): string | null {
  let last: string | null = null;
  for (const t of file.threads) for (const m of t.messages) if (!readsNothing(m) && (!last || m.at > last)) last = m.at;
  return last;
}
