/**
 * What a turn's end refused (reply-card.ts applyReplyCards `refused`), without the label note on a line it wrote: the note
 * says the line's thread has no description yet, never that the line was not written (reply-card-told.ts `described`).
 */
export const refusedNotWritten = <R extends { reason?: string }>(refused: readonly R[]): R[] => refused.filter((r) => !/: your line was written; /.test(r.reason ?? ''))
