import { createContext } from 'react';
import type { OrgThread } from '@/api/org-threads';

/**
 * The thread whose card this letter or Board choice is answered on, or none (the inbox, the Board, the Org page): an answer there
 * says how far the card went, so it reads the rest of its Request that he had before him (core/org/held-thread-model.ts).
 */
export const AnswerCard = createContext<OrgThread | null>(null);

/** The thread whose decision box draws the answer (thread-card-decision.tsx), as it asks him: his words stand in the field he sent them from (stay-said.tsx HeldField). None: a row with no such box. */
export const AnswerThread = createContext<OrgThread | null>(null);
