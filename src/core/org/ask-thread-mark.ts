/**
 * The mark of a thread Walnut opened for a task's question (ask-threads.ts), read by one function in a
 * module with no imports of its own: the thread model's own modules read it too, and through
 * ask-threads.ts, which imports the model, they would import themselves.
 */
import type { OrgThread } from './thread-types.js';

/** Walnut opened this thread for a task's question. */
export const isAskThread = (t: Pick<OrgThread, 'askThread'>): boolean => !!t.askThread;

/** The decision id that mark was made for (the question the thread was opened for). */
export const askMarkId = (t: Pick<OrgThread, 'askThread'>): string | undefined => t.askThread?.id;
