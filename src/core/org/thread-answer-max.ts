/**
 * An answer kept whole up to this; the view folds it to a few lines. Its own module, with no imports,
 * so the web can call the reply's own rules (reply-part.ts, through web card-live-thread.ts) without
 * the store's model (threads-model.ts).
 */
export const THREAD_ANSWER_MAX = 16_000;
