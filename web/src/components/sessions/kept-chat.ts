/**
 * The kept elements of a session chat (experiment stable_chat_scrollers, utils/kept-element.ts):
 * a panel keeps everything from its root down to the timeline's scroll box, a history drawn on
 * its own (the Focus dock, a Notes chat) keeps its thread frame and its scroll box.
 */
export const PANEL_CHAIN = ['root', 'split', 'chatCol', 'body', 'stack', 'history'] as const;
export const HISTORY_CHAIN = ['stack', 'history'] as const;

export type KeptPanel = Readonly<Record<typeof PANEL_CHAIN[number], HTMLDivElement>>;
/** What a chat history draws into: the thread frame and, inside it, the scroll box. */
export type KeptHistory = Readonly<{ stack: HTMLDivElement; history: HTMLDivElement }>;
