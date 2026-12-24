/**
 * What the parts of a message share about its keys, for every card that draws one (a Threads card's
 * box, the chat's card). No observer and no element here (keys-below.ts has those).
 */
import { createContext } from 'react';

/**
 * The look of a message's two keys, the same on every card that draws one message (a Threads card's box,
 * the chat's card), Reply first and Acknowledge at the row's end: one answer stood in both at once, each
 * with its own look and order (2026-12-23). A new look goes here, for both.
 */
export const MESSAGE_KEYS = { reply: 'btn btn-sm btn-ghost', ack: 'btn btn-sm org-thread-entry-ack' } as const;

/** Inside a decision's box: his choice is said in the box's own last row, so its field says it no second time (thread-decision-box.tsx, stay-said.tsx). */
export const StayInRow = createContext(false);
