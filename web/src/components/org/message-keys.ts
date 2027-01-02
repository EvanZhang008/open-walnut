/**
 * What the parts of a message share about its keys, for every card that draws one (a Threads card's
 * box, the chat's card). No observer and no element here (keys-below.ts has those).
 */
import { createContext, type ReactNode } from 'react';
import type { Aside } from './ack-stay';

/**
 * The look of a message's two keys, the same on every card that draws one message (a Threads card's box,
 * the chat's card), Reply first and Acknowledge at the row's end: one answer stood in both at once, each
 * with its own look and order (2026-12-23). A new look goes here, for both.
 */
export const MESSAGE_KEYS = { reply: 'btn btn-sm btn-ghost', ack: 'btn btn-sm org-thread-entry-ack' } as const;

/** Inside a decision's box: his choice is said in the box's own last row, so its field says it no second time (thread-decision-box.tsx, stay-said.tsx). */
export const StayInRow = createContext(false);

/** The Reply key of the chat card a decision stands on, for its last row once he chose (thread-decision-box.tsx); null: the card's own foot has it. */
export const CardReplyKey = createContext<ReactNode>(null);

/** The status word the head of the chat card a decision stands on says: its box says that word no second time (thread-card-boxes.tsx). */
export const CardHeadStatus = createContext<string | undefined>(undefined);
/** What he picked on the lighter chat card's question ("Chose ..."), which its last row says where its status stood; undefined: nothing yet, or not that card. */
export const CardChoiceSaid = createContext<string | undefined>(undefined);

/** The card as a whole stands aside from him (ack-stay-place.ts asideOf), which it says itself: nothing in it asks him, as a decision put aside alone does not. Null: it does not. */
export const CardAside = createContext<Aside | null>(null);
