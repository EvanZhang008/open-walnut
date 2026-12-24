/**
 * Words the node said are not for him to read, read on the card's own marks too (2026-12-23). A reply
 * stored acknowledged by its node (`acted.how` "done", thread-requests.ts), or holding words a thread
 * handed on keeps from him (kind working by the node's word, the thread pending), is only the numbered
 * layer. The card's Acknowledge key, its counts and every phone app already installed read the older
 * marks (`readAt`, `entriesRead`: thread-view.ts exchangesOf, summaryUnread), so a done reply still
 * showed "Need you to read" with its key (the real use of this change found it). In the same write, the
 * entries whose words are such a reply get the mark his Acknowledge of that one box would give them
 * (thread-answer-ack.ts ackAnswersOn, the one rule); no other entry is touched. Pure.
 */
import type { OrgThread, ThreadsFile } from './threads-model.js';
import { ackAnswersOn, type AckSeen } from './thread-answer-ack.js';
import { validReplies, isTold } from './thread-requests.js';
import { descriptionOf } from './thread-reply-view.js';
import { summaryAt } from './thread-reply-standing.js';
import { says } from './thread-text-stands.js';
import { exchangesOf, summaryUnread } from './thread-view.js';

/** The words on `t` its node said are not for him to read. */
function quietWords(t: OrgThread): string[] {
  const all = [t.opener, ...t.messages].flatMap((h) => validReplies((h as { replies?: unknown } | undefined)?.replies));
  // One said again later (`in`) whose words are also the later reply's own: those are his to read.
  const news = all.filter((r) => !r.acted);
  return all.filter((r) => (r.acted?.how === 'done' && !(r.acted.in && news.some((n) => says(n.text, r.text)))) || (t.state === 'pending' && isTold(r) && !!r.said))
    .map((r) => r.text);
}

function markOne(t: OrgThread, at: string): OrgThread {
  const quiet = quietWords(t);
  if (!quiet.length) return t;
  const isQuiet = (words: string | undefined): boolean => !!words?.trim() && quiet.some((q) => says(q, words));
  const seen: AckSeen[] = exchangesOf(t).filter((x) => !!x.answer && !x.known && isQuiet(x.answer.text))
    .map((x) => ({ id: x.messages[x.messages.length - 1]!.id, at: x.answer!.at }));
  if (summaryUnread(t) && isQuiet(descriptionOf(t))) seen.push({ id: 'description', at: summaryAt(t) ?? undefined });
  if (!seen.length) return t;
  const read = ackAnswersOn(t, seen, at);
  return read.ok && !read.none ? { ...t, messages: read.messages, ...(read.entriesRead ? { entriesRead: read.entriesRead } : {}) } : t;
}

/** `file` with those words read on every thread this write changed. */
export function withQuietRead(before: ThreadsFile, file: ThreadsFile, at: string): ThreadsFile {
  const was = new Set(before.threads);
  let changed = false;
  const threads = file.threads.map((t) => {
    const next = was.has(t) ? t : markOne(t, at);
    if (next !== t) changed = true;
    return next;
  });
  return changed ? { ...file, threads } : file;
}
