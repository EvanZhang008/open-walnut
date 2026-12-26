/**
 * How the chat of the cards' session comes on screen from them (threads_card_boxes): where there is a way,
 * his bubble is a button and a box's menu offers Show in chat. Each surface that draws thread cards says it
 * where it mounts them: the strip above the chat (CHAT_IN_VIEW: it is there already), the Threads pane and
 * Threads only (the page's own switch to the chat). Whether the chat is beside the cards, under them or put
 * away is never asked of a width: the press looks whether it is on screen (thread-chat-jump.ts) and calls
 * this only when it is not (2026-12-26: on a phone, in a narrow window and in Threads only the one lies over
 * the other, and the press did nothing or was no press). The Org page and a task row have no way to a chat,
 * so they leave the default (none). Guard: tests/web/thread-chat-beside-guard.test.ts.
 */
import { createContext, useContext } from 'react';

/** Brings the chat on screen, by the page's own switch. */
export type BringChat = () => void;

/** The chat is always on screen with these cards: nothing to switch. */
export const CHAT_IN_VIEW: BringChat = () => {};

export const ChatBeside = createContext<BringChat | null>(null);

/** How the chat of these cards comes on screen; null: it cannot from here. */
export function useBringChat(): BringChat | null {
  return useContext(ChatBeside);
}

/** The chat of these cards is on screen beside them, or one press away. */
export function useChatBeside(): boolean {
  return useContext(ChatBeside) !== null;
}
