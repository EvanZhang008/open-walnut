/**
 * Where a draft's uploaded attachments are kept beside its words, on this
 * device only: `walnut.attachments:<draft key>`. Not a `draft:` key, so the
 * words' mirror (utils/drafts.ts) never takes them for text. Written by
 * ChatInput, removed with the draft (drafts.ts discardDraft).
 */
export const KEPT_ATTACHMENTS_PREFIX = 'walnut.attachments:';

/**
 * The kept attachments of a send on its way, per draft key, by their ids: they stay kept (a reload finds them), and a box that
 * mounts under the key meanwhile leaves them out, as it leaves out the words (drafts.ts shownDraft, draftHolds); a refused send
 * brings them back to that box (its send news).
 */
export const sendingKept = new Map<string, ReadonlySet<string>>();
