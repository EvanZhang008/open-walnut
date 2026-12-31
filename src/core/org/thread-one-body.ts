/**
 * What the write that opens a thread says to the user is ONE message: a decision card that draws both
 * its first post and its question reads as two messages for one matter. An opener may hand two texts, the first post (`text`) and the summary (`reply`); the store keeps one:
 *  - the message is the summary when given, else the first post. It is the first post's words and, on
 *    a thread with a summary or one that waits on the user, the summary's too: the same words written at
 *    one time, which every reader draws, counts and reads once (thread-reply-view.ts summaryHost);
 *  - the paragraphs of the other text that neither the message nor the card's title or question says go
 *    to the Description, never cut.
 * On the one path every write takes (threads-store.ts mutateThreads), so no way of opening has a rule
 * of its own. The replies keep it once too: thread-requests-replies.ts fileOne `post`. Old threads
 * stay as they are.
 *
 * A decision asked again in other words while it waits: its first post was the old words, so it is
 * read (history behind Earlier), never a second box beside the new ones. Pure.
 */
import type { OrgThread, ThreadsFile } from './threads-model.js';
import { descriptionOf, flat, HOST_MS, replyKeyOf } from './thread-reply-view.js';
import { clipTo, THREAD_REPLY_MAX } from './thread-answer-max.js';

/** `words` hold `part` whole, never inside a word ("Yes" is not in "Yesterday"). */
const says = (words: string, part: string): boolean => ` ${flat(words)} `.includes(` ${flat(part)} `);

/** `text`'s paragraphs that none of `said` holds. */
const unsaid = (text: string, said: readonly string[]): string => text.split(/\n[^\S\n]*\n/).filter((p) => p.trim() && !said.some((s) => says(s, p))).join('\n\n').trim();

/** The two are one message of the node: the one text its write stored in both places, at one time. Pure. */
export const oneMessage = (a: { text: string; at: string }, b: { text: string; at: string }): boolean =>
  flat(a.text) === flat(b.text) && Math.abs(Date.parse(a.at) - Date.parse(b.at)) <= HOST_MS;

/** A thread as its opening write left it, holding one message. Pure. */
export function oneBody(t: OrgThread): OrgThread {
  const post = t.opener;
  // The user's own first post tells the user nothing new: it keeps its words, and the answer beside it is the one to read.
  if (!post || post.by === 'human') return t;
  const given = descriptionOf(t)?.trim();
  const body = given || post.text.trim();
  const next: OrgThread = { ...t };
  if (given && given !== post.text) {
    const rest = unsaid(post.text, [given, t.description ?? '', t.title, t.ask ?? '']);
    next.opener = { ...post, text: given };
    if (rest) next.description = [t.description?.trim(), rest].filter(Boolean).join('\n\n');
  }
  // A question's words are where its card reads them, the summary.
  if (!given && t.state === 'needs') {
    next.reply = clipTo(body, THREAD_REPLY_MAX);
    if (next.reply !== body) { next.replyWhole = body; next.replyKey = replyKeyOf(next.reply); }
    next.replyAt = post.at;
    next.reply_by = post.by;
    if (post.sid) next.reply_sid = post.sid;
    if (post.host) next.reply_host = post.host;
    if (post.id) next.last = post.id;
  }
  return next.opener === t.opener && next.reply === t.reply ? t : next;
}

/** `t` after a write that gave the decision its first post asks other words, with that post read. Pure. */
function askedAgain(was: OrgThread, t: OrgThread): OrgThread {
  const post = was.opener;
  // The card's words were the first post's: the write that stored both named it.
  const its = !!post?.id && was.last === post.id;
  if (!post || t === was || !t.opener || was.closed || t.closed || was.state !== 'needs' || t.state !== 'needs' || !its || t.entriesRead?.opener === post.at) return t;
  const now = descriptionOf(t);
  if (!now?.trim() || now === descriptionOf(was)) return t;
  return { ...t, entriesRead: { ...t.entriesRead, opener: post.at } };
}

/** `after`, a write at `at`, with each thread it opened, and each decision it asked again, holding one message. The same object when none does. Pure. */
export function withOneBody(before: ThreadsFile, after: ThreadsFile, at: string): ThreadsFile {
  if (after === before) return after;
  const had = new Map(before.threads.map((t) => [t.id, t]));
  const opened = (t: OrgThread) => !!t.opener && !t.messages.length && !t.movedFrom && !t.closed && Math.abs(Date.parse(t.updatedAt) - Date.parse(at)) <= HOST_MS;
  let changed = false;
  const threads = after.threads.map((t) => {
    const was = had.get(t.id);
    // A thread put back as it was, or that comes from another node, was opened before.
    const next = was ? askedAgain(was, t) : opened(t) ? oneBody(t) : t;
    if (next !== t) changed = true;
    return next;
  });
  return changed ? { ...after, threads } : after;
}
