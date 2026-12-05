/**
 * A thread read with no opening tag in its node's words (experiment threads_card_stream): before the
 * readers took an opening written inline (lib/card-open-inline.ts; 2026-12-05 14:37Z), a reply that
 * wrote one went whole on its card, the raw tag at its head, and was stored so. Every read of a
 * thread (both stores: threads-model.ts normalizeThread, threads-db.ts loadNode) takes the tag off
 * its summary (`reply`, `replyWhole`, `replyEarlier`), its latest line, its first post and each
 * answer, so no card, chat, op answer or model read shows one. Nothing is written back for it: a
 * write of the thread stores what was read. Text with no tag is left as it is (the same object).
 */
import { withoutOpeningTags } from '../../lib/card-open-inline.js';
import { replyKeyOf } from './thread-reply-view.js';
import type { OrgThread, ThreadMessage } from './threads-model.js';

/** Each message's answer with no opening tag. The message itself when its answer held none. Pure. */
function cleanMessage(m: ThreadMessage): ThreadMessage {
  const text = m.answer?.text;
  if (typeof text !== 'string') return m;
  const clean = withoutOpeningTags(text);
  return clean === text ? m : { ...m, answer: { ...m.answer!, text: clean } };
}

/** The thread with no opening tag in the node's words, in place (a thread just read). */
export function withoutOpeningTagsIn(t: OrgThread): OrgThread {
  if (typeof t.reply === 'string') {
    const clean = withoutOpeningTags(t.reply);
    if (clean !== t.reply) {
      // The whole and the earlier note were written beside the reply as it was: they stay beside it.
      if (t.replyKey && t.replyKey === replyKeyOf(t.reply)) t.replyKey = replyKeyOf(clean);
      t.reply = clean;
    }
  }
  if (typeof t.replyWhole === 'string') t.replyWhole = withoutOpeningTags(t.replyWhole);
  if (typeof t.replyEarlier === 'string') t.replyEarlier = withoutOpeningTags(t.replyEarlier);
  if (typeof t.latest === 'string') t.latest = withoutOpeningTags(t.latest);
  if (t.opener && typeof t.opener.text === 'string') {
    const clean = withoutOpeningTags(t.opener.text);
    if (clean !== t.opener.text) t.opener = { ...t.opener, text: clean };
  }
  if (Array.isArray(t.messages)) t.messages = t.messages.map(cleanMessage);
  return t;
}
