/**
 * The red dot of a watched thread (his keys in the bar over the Threads list, web ThreadWatchBar.tsx): something was written on it
 * for him since he last opened it there. `watched.newsAt` is stamped by the one write of a threads file (threads-store.ts
 * mutateThreads), so every door that writes on a card counts, and `watched.seenAt` when he opens it (`watch_seen`).
 *
 * News is what he would read: its latest line, its words, a decision put to him, an answer or a reply. What he does himself, a
 * read mark, a new place or state alone is none, nor are words a merge or a split only moved. An older version keeps both fields unread.
 */
import { answerTo, cardSays } from './thread-said.js';
import type { OrgThread, ThreadsFile } from './thread-types.js';

/** Each thing he reads on the card, as it reads now: one that was not there before is news, one that went is not. */
const words = (tag: string, text: string | undefined): string[] => (text ? [`${tag} ${text}`] : []);
const said = (t: OrgThread): string[] => [
  ...words('latest', t.latest), ...words('reply', cardSays(t)?.text), ...words('needs', t.needsAt),
  // A question its task's report placed here (thread-report-ask.ts) waits on him with no word written on the card itself.
  ...(t.reportAsk ? [`asks ${t.reportAsk.id} ${t.reportAsk.explainedAt ?? t.reportAsk.at}`] : []),
  ...t.messages.flatMap((m) => [...words(`answer ${m.id}`, answerTo(m)?.text), ...(m.replies ?? []).map((r) => `under ${m.id} ${r.id ?? r.name} ${r.text}`)]),
];
const saysMore = (was: OrgThread, t: OrgThread): boolean => { const had = new Set(said(was)); return said(t).some((x) => !had.has(x)); };

/** `after`, with the time of the news on each watched thread this write put words on; the same object when there is none. Never for a write that only moves what is there (a merge, a split, their Undo). Pure. */
export function stampWatchNews(before: ThreadsFile, after: ThreadsFile, at: string): ThreadsFile {
  let changed = false;
  const threads = after.threads.map((t) => {
    if (!t.watched || t.closed) return t;
    const was = before.threads.find((x) => x.id === t.id);
    // A thread that came in with its record (a move) brings its own mark; a write of his own is no news to him.
    if (!was || was === t || (t.by === 'human' && t.updatedAt !== was.updatedAt) || !saysMore(was, t)) return t;
    changed = true;
    return { ...t, watched: { ...t.watched, newsAt: at } };
  });
  return changed ? { ...after, threads } : after;
}

/** Its dot is lit. */
export const hasWatchNews = (t: { watched?: { newsAt?: string; seenAt?: string } | undefined }): boolean => !!t.watched?.newsAt && t.watched.newsAt > (t.watched.seenAt ?? '');
