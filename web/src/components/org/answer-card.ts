import { createContext } from 'react';
import type { OrgThread } from '@/api/org-threads';

/**
 * The thread whose card this letter or Board choice is answered on, or none (the inbox, the Board, the Org page): an answer there
 * says how far the card went, so it reads the rest of its Request that he had before him (core/org/held-thread-model.ts).
 */
export const AnswerCard = createContext<OrgThread | null>(null);
