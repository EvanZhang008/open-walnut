/**
 * The lighter thread card (experiment threads_light_card): the
 * same words and keys as the default card in less room. A card drawn so has LIGHT_CARD on its root: a card
 * in the list, an item of By conversation, a card in the chat. Its looks are the thread-light-*.css
 * sheets, each rule under that class, so a card without it is drawn as before.
 *
 * The card above a chat is drawn so too, in its bounded room (useLightAbove; top-thread-light.css). Not the option rows of the inbox
 * and the Boards: none of them has the class. A part drawn in both asks useLightCard() where it is drawn.
 */
import { createContext } from 'react';
import { useExperimental, useExperimentalFlags } from '@/hooks/useExperimental';
import { replyIsCardIn } from '@open-walnut/thread-view';
import { useKeysBelow } from './keys-below';

/** The class of a card drawn lighter. */
export const LIGHT_CARD = 'thread-light';

/** Is the card drawn lighter here? It draws the Requests of a thread, so it is on only with them. */
export function useLightCard(): boolean {
  const on = useExperimental('threads_light_card');
  const requests = useExperimental('threads_request_response');
  return useKeysBelow() && requests && on;
}

/**
 * Is the card above a chat drawn lighter? Asked by what draws it (TopThread.tsx, ThreadAskCard.tsx), which then gives it the place of a card
 * in the list (keys-below.ts KeysBelowPlace). Only as boxes: a plain card there has no lighter parts.
 */
export function useLightAbove(): boolean {
  const light = useLightCard(), boxes = useExperimental('threads_card_boxes');
  return replyIsCardIn(useExperimentalFlags()) && boxes && light;
}

/** The card's head holds its tools (thread-light-head.tsx), so the row at its foot draws none of them (thread-card-answer.tsx ThreadTools). */
export const ToolsInHead = createContext(false);
