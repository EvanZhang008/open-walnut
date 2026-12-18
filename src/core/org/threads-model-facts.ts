/**
 * The thread store's plain facts the thread ops name (its states, a title's cap, the refusal they
 * match), in a module with no imports, so the op registry (src/ops/org-threads.ts), which the slim
 * CLI bundles whole (src/cli-fast.ts), reads them without loading the store's model
 * (threads-model.ts, which re-exports each).
 */
export const THREAD_STATES = ['new', 'working', 'needs', 'answered', 'pending'] as const;
export type ThreadState = typeof THREAD_STATES[number];
/** The states his view keeps out of sight (unless overdue with something for him: thread-view.ts shownToHim). */
export const HIDDEN_STATES: ReadonlySet<ThreadState> = new Set(['new', 'working', 'pending']);

export const THREAD_TITLE_MAX = 120;
/** A thread's own description (OrgThread.description, threads_explicit_open): the store's message cap (thread-answer-max.ts STORE_CUT_CAPS). */
export const THREAD_DESCRIPTION_MAX = 8000;

/** In a refusal of a claim his words were read against (thread-seen-check.ts): the op's hint offers no user_words retry for it (ops/org-threads.ts). */
export const READ_REFUSAL = 'Walnut read those words and they do not react to it';
