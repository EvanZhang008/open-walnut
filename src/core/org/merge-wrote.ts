/**
 * The message a merge wrote with nothing left open (merge-message.ts), told from what somebody said. It stands handled from the
 * start and answers nothing of his, so a rule that asks "was anything said under his words" asks `saidUnder`, never whether
 * replies are stored there: his unanswered question stays unanswered, and his next words join it. Pure, browser-safe.
 */
import type { ThreadReply } from './thread-requests.js';

type Marks = Partial<Pick<ThreadReply, 'mergeOf' | 'acted' | 'at'>>;

/** A message a merge wrote with nothing left open: handled from the start, so nobody read it and it says nothing of the thread's matter. */
export const mergeWrote = (r: Marks): boolean => !!r.mergeOf && r.acted?.how === 'done' && r.acted.at === r.at;

/** Something was said under these words: a stored message that is not a merge's own. */
export const saidUnder = (h: object | null | undefined): boolean => !!(h as { replies?: readonly Marks[] } | null | undefined)?.replies?.some((r) => !mergeWrote(r));
