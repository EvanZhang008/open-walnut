/**
 * How a session places the user's chat messages, in a module that imports nothing of Threads (the filing, the
 * prompt and user-asks read it with no import cycle through the model:
 * tests/core/dynamic-import-cycle-ratchet.test.ts). It replaces three switches (threads_agent_files,
 * threads_chat_first, threads_explicit_open) and holds for everyone: the agent alone files the user's
 * messages, a chat message is chat until the agent opens or joins a thread for it, and a thread for
 * a chat is opened by one thread_create call; no id is offered beside the user's messages.
 */

/**
 * A chat message Walnut holds on its own while a turn runs (`chatOnly`) is no thread yet, so nothing
 * offers it to a session (the open-thread list, thread_list, the status question, the tidy reminder, a
 * create's receipt): only thread_create makes it one. If the status question offered such a message, its
 * answer would title it and turn a short acknowledgement into a thread. Pure.
 */
export const heldAsChat = (t: { chatOnly?: unknown }): boolean => !!t.chatOnly;
/** `items` (lines or marks by thread id) without those naming a held chat among `threads` (heldAsChat). Pure. */
export function notOnHeldChat<T extends { id: string }>(threads: ReadonlyArray<{ id: string; chatOnly?: unknown }>, items: readonly T[]): T[] {
  const held = new Set(threads.filter(heldAsChat).map((t) => t.id));
  return held.size ? items.filter((l) => !held.has(l.id)) : [...items];
}
/**
 * How Walnut tells a session to join thread `id` into `into`: the call, as every merge is (the hidden
 * line only files a message while chatting; every other thread action is a call). Every hint and Stop
 * check that names a join says it through this (tests/core/org/explicit-open-no-merge-line-guard.test.ts).
 */
export const joinWords = (id: string, into = 'th-...', answered = false): string =>
  `thread_update {"id":"${id}","merge_into":"${into}"${answered ? LEFT_OPEN_ARG : ''}}`;
/** What a merge call of a thread the session already wrote on carries too (thread-merge-left.ts needsLeft): what it leaves open. */
export const LEFT_OPEN_ARG = ',"left_open":"..."';
/** A card line's merge= with no words of the user merges nothing (reply-card-merged.ts turnWordsNow). Pure. */
export const mergeLineRefused = (c: { merge?: string; words?: string }): boolean => !!c.merge && !c.words;
/** What the session is told of such a line: nothing merged, and the one way that does. */
export const mergeLineRefusal = (id: string, into: string): string =>
  `Thread ${id}: a card line's merge= merges nothing, ${id} stays open with his message on it; only when it is the same matter as ${into} and his question there has its answer, join them by ${joinWords(id, into, true)}`;
