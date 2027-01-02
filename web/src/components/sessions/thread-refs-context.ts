/**
 * The seams reference cards need in code the chat history draws (experiment threads_ref_cards).
 * A type and one context, so a thread line can read them without importing the cards.
 */
import { createContext, type ReactNode } from 'react';

/** Open a thread right here, under the message the click was in (ChatThreadRefs.tsx); null: no chat row takes it. */
export const ThreadInPlaceContext = createContext<((threadId: string) => void) | null>(null);

/** What a decision drawn alone tells the chat card around it: its box says the card's words now, and what he chose there. */
/** `there`: he answered it elsewhere, no press on this card. */
export interface BoxSays { says: boolean; chose?: string; there?: boolean; /** The question he chose on, by the id of the message that asked it. */ on?: string }

/** What the chat card around a decision drawn alone says already: its words, `asked` where they asked for a decision (`row`: its message), and `onSays`, told what the decision's box says. */
/** `keep`: what his choice's grey is kept under while the page lives (AckStayOpts.keep): the card's row is drawn anew as its turn ends. */
export interface DecisionOnly { said: string; /** The one question it asks, by its name (questionNameOf); none: what the thread asks first. */ of?: string; keep?: string; past?: boolean; asked?: { row?: string }; onSays?: (box: BoxSays) => void }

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
  decisionOnly?: DecisionOnly;
  /** The place's own key, at the end of the line that names the task. */
  end?: ReactNode;
}
