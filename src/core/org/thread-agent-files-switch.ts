/**
 * The two switches of src/core/org/thread-agent-files.ts, kept apart in a module that imports nothing of
 * Threads: threads_agent_files (part 1), and threads_chat_first (part 2, thread-chat-first.ts), in force
 * only with the first on. The filing (thread-one-matter.ts forNowMark), the prompt and user-asks read
 * them here, with no import cycle through the model (tests/core/dynamic-import-cycle-ratchet.test.ts).
 */
import { experimentCache } from '../experimental-cache.js';

const flag = experimentCache('threads_agent_files');
/** Part 2 (experiment threads_chat_first, thread-chat-first.ts): his chat message is chat until a line of the node's takes it. */
const chatFlag = experimentCache('threads_chat_first');

/** The switch as last read. Sync. */
export const agentFilesNow = (): boolean => flag.now();
/** The switch, read from the config now. */
export const agentFilesOn = (): Promise<boolean> => flag.on();
/** Test seam: set the switch as if read. */
export const setAgentFilesForTest = (on: boolean): void => flag.set(on);

/** threads_chat_first as last read: in force only with threads_agent_files on too. Sync. */
export const chatFirstNow = (): boolean => chatFlag.now() && flag.now();
/** Both switches read from the config now; answers chatFirstNow. */
export const chatFirstOn = async (): Promise<boolean> => { await Promise.all([flag.on(), chatFlag.on()]); return chatFirstNow(); };
/** Test seam: set threads_chat_first as if read (threads_agent_files is set apart, setAgentFilesForTest). */
export const setChatFirstForTest = (on: boolean): void => chatFlag.set(on);
/** Each switch as the config reads it (session prompt-inputs.ts readSwitches). */
export const setAgentFiles = (on: boolean): void => flag.set(on);
export const setChatFirst = (on: boolean): void => chatFlag.set(on);

/**
 * Read both switches now and again on each config change (`follow` subscribes the reader), as server.ts
 * starts it. Never throws.
 */
export async function followAgentFiles(follow: (fn: () => void) => void): Promise<void> {
  await chatFirstOn().catch(() => false);
  follow(() => { void chatFirstOn().catch(() => {}); });
}
