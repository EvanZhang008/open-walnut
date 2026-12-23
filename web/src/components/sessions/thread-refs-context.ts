/**
 * The seams reference cards need in code the chat history draws (experiment threads_ref_cards).
 * A type and one context, so a thread line can read them without importing the cards.
 */
import { createContext, type ReactNode } from 'react';

/** Open a thread right here, under the message the click was in (ChatThreadRefs.tsx); null: no chat row takes it. */
export const ThreadInPlaceContext = createContext<((threadId: string) => void) | null>(null);

/** One thread's whole card drawn away from its own list (org/ThreadRefCard.tsx). */
export interface ThreadRefCardProps {
  /** The task whose surface shows it ('': none known), and the task that owns the thread. */
  viewer: string;
  node: string;
  id: string;
  /** The viewer leads the owner: his reply goes to the owner, and the viewer's session is told. */
  below: boolean;
  /** Draw the newest entry alone; called when he asks for the whole card. */
  compact?: (() => void) | undefined;
  /**
   * Its decision alone: the question, its choices and its field, as its card draws them, for a card in the
   * chat (sessions/chat-thread-card.tsx) that says the thread's name and `said` already. Nothing once it asks none.
   */
  decisionOnly?: { said: string };
  /** The place's own key, at the end of the line that names the task. */
  end?: ReactNode;
}
