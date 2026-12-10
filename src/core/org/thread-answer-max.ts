/**
 * The caps the reply's pure rules read (reply-part.ts, reply-earlier-of.ts), in a module with no
 * imports so the web can call those rules without the store's model (threads-model.ts).
 *
 * An answer kept whole up to this; the view folds it to a few lines. Its own module, with no imports,
 * so the web can call the reply's own rules (reply-part.ts, through web card-live-thread.ts) without
 * the store's model (threads-model.ts).
 */
export const THREAD_ANSWER_MAX = 16_000;

/** The most a thread's `reply` holds (threads-model.ts re-exports it). */
export const THREAD_REPLY_MAX = 2000;

/** The most of an earlier result its note keeps under newer words (thread-one-matter.ts re-exports it). */
export const EARLIER_MAX = 400;
