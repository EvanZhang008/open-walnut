/**
 * The two switches of src/core/org/thread-agent-files.ts, kept apart in a module that imports nothing of
 * Threads: threads_agent_files (part 1), and threads_chat_first (part 2, thread-chat-first.ts), in force
 * only with the first on. The filing (thread-one-matter.ts forNowMark), the prompt and user-asks read
 * them here, with no import cycle through the model (tests/core/dynamic-import-cycle-ratchet.test.ts).
 */
import { experimentCache } from '../experimental-cache.js';

const flag = experimentCache('threads_agent_files', { kept: true });
/** Part 2 (experiment threads_chat_first, thread-chat-first.ts): his chat message is chat until a line of the node's takes it. */
const chatFlag = experimentCache('threads_chat_first', { kept: true });
/** Part 3 (experiment threads_explicit_open, thread-explicit-open.ts): a thread for his chat is opened by one call; no id is offered on his messages. */
const openFlag = experimentCache('threads_explicit_open', { kept: true });

/** The switch as last read. Sync. */
export const agentFilesNow = (): boolean => flag.now();
/** The switch, read from the config now. */
export const agentFilesOn = (): Promise<boolean> => flag.on();

/** threads_chat_first as last read: in force only with threads_agent_files on too. Sync. */
export const chatFirstNow = (): boolean => chatFlag.now() && flag.now();
/** Both switches read from the config now; answers chatFirstNow. */
export const chatFirstOn = async (): Promise<boolean> => { await Promise.all([flag.on(), chatFlag.on(), openFlag.on()]); return chatFirstNow(); };
/** threads_explicit_open as last read: in force only with threads_chat_first in force. Sync. */
export const explicitOpenNow = (): boolean => openFlag.now() && chatFirstNow();
/**
 * threads_explicit_open: his chat message Walnut holds on its own while a turn runs (`chatOnly`) is no
 * thread yet, so nothing offers it to a session (the open-thread list, thread_list, the status question,
 * the tidy reminder, a create's receipt): only thread_create makes it one (QA 2026-12-18: the status
 * question titled such a message and its answer made "Sounds good" a thread). Pure but for the switches.
 */
export const heldAsChat = (t: { chatOnly?: unknown }): boolean => explicitOpenNow() && !!t.chatOnly;
/** `items` (lines or marks by thread id) without those naming his held chat among `threads` (heldAsChat). Pure but for the switches. */
export function notOnHeldChat<T extends { id: string }>(threads: ReadonlyArray<{ id: string; chatOnly?: unknown }>, items: readonly T[]): T[] {
  const held = new Set(threads.filter(heldAsChat).map((t) => t.id));
  return held.size ? items.filter((l) => !held.has(l.id)) : [...items];
}
/** All three read from the config now; answers explicitOpenNow. */
/**
 * How Walnut tells a session to join thread `id` into `into`: its card line's merge= (`line`: that thread's card line), or
 * with threads_explicit_open the call, as every merge is then (2026-12-18, the user: the hidden line only files while
 * chatting, the rest are calls). Every hint, Stop check and proposal that names a join says it through this
 * (tests/core/org/explicit-open-no-merge-line-guard.test.ts).
 */
export const joinWords = (line: string, id: string, into = 'th-...'): string =>
  explicitOpenNow() ? `thread_update {"id":"${id}","merge_into":"${into}"}` : line.replace(/ state="[a-z]+"\/>$/, () => ` merge="${into}"/>`);
/** A card line's merge= with no words of his: with threads_explicit_open it merges nothing (reply-card-merged.ts mergesAsked). */
export const mergeLineRefused = (c: { merge?: string; words?: string }): boolean => explicitOpenNow() && !!c.merge && !c.words;
/** What the session is told of such a line: nothing merged, and the one way that does. */
export const mergeLineRefusal = (id: string, into: string): string =>
  `Thread ${id}: a card line's merge= merges nothing, ${id} stays open with his message on it; only when it is the same matter as ${into} and his question there has its answer, join them by thread_update {"id":"${id}","merge_into":"${into}"}`;
export const explicitOpenOn = async (): Promise<boolean> => { await chatFirstOn(); return explicitOpenNow(); };
/** Each switch as the config reads it (session prompt-inputs.ts readSwitches), and as a test sets it: one setter per switch. */
export const setAgentFiles = (on: boolean): void => flag.set(on);
/** threads_chat_first's own; threads_agent_files is set apart (setAgentFiles). */
export const setChatFirst = (on: boolean): void => chatFlag.set(on);
/** threads_explicit_open's own. */
export const setExplicitOpen = (on: boolean): void => openFlag.set(on);

/**
 * Read the three switches now and again on each config change (`follow` subscribes the reader), as server.ts
 * starts it. Never throws.
 */
export async function followAgentFiles(follow: (fn: () => void) => void): Promise<void> {
  await chatFirstOn().catch(() => false);
  follow(() => { void chatFirstOn().catch(() => {}); });
}
