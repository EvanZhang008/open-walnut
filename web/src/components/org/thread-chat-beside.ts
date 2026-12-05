/**
 * Whether the chat of the cards' session is on screen beside them (threads_card_boxes; review round
 * 2, R2-3): only then is his bubble a button and a box's menu offers Show in chat. Each surface that
 * draws thread cards says it where it mounts them: the Threads pane beside the chat and the strip
 * above it (true), Threads only (while its chat is shown beside it); the Org page and a task row
 * draw no chat, so they leave the default (false). Guard: tests/web/thread-chat-beside-guard.test.ts.
 */
import { createContext, useContext } from 'react';

export const ChatBeside = createContext(false);

/** The chat of these cards is on screen beside them. */
export function useChatBeside(): boolean {
  return useContext(ChatBeside);
}
