/**
 * The red dot of a watched thread (his keys in the bar over the Threads list, web ThreadWatchBar.tsx): something was written on it
 * for him since he last opened it there. `watched.newsAt` is stamped by the one write of a threads file (threads-store.ts
 * mutateThreads), so every door that writes on a card counts, and `watched.seenAt` when he opens it (`watch_seen`).
 *
 * News is what he would read: its latest line, its words, a decision put to him, an answer or a reply. What he does himself, a
 * read mark, a new place or state alone is none, nor are words a merge or a split only moved. What he does on the card, wherever
 * he does it (Acknowledge, a choice, a reply), puts the dot out: he has dealt with it (2026-12-29: it stayed lit after his Acknowledge). An older version keeps both fields unread.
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

/** Words filed with a write may say a time a little before it. */
const filedFrom = (at: string): string => new Date(Date.parse(at) - 60_000).toISOString();

/** `after`, with the time of the news on each watched thread this write put words on; the same object when there is none. Never for a write that only moves what is there (a merge, a split, their Undo). Pure. */
export function stampWatchNews(before: ThreadsFile, after: ThreadsFile, at: string): ThreadsFile {
  let changed = false;
  const threads = after.threads.map((t) => {
    if (!t.watched) return t;
    const was = before.threads.find((x) => x.id === t.id);
    // A thread that came in with its record (a move) brings its own mark.
    if (!was || was === t) return t;
    // A write of his own is no news to him. A watch mark alone (a new place in the bar) moves no change time, and is none.
    const his = t.by === 'human' && t.updatedAt !== was.updatedAt;
    if (his ? !hasWatchNews(t) : t.closed || !saysMore(was, t)) return t;
    changed = true;
    // Its first news here: what stood on it before that is not new to him, whenever he took it to watch.
    return { ...t, watched: { ...t.watched, ...(his ? { seenAt: at } : { newsAt: at, seenAt: t.watched.seenAt ?? filedFrom(at) }) } };
  });
  return changed ? { ...after, threads } : after;
}

/** Its dot is lit. */
export const hasWatchNews = (t: { watched?: { newsAt?: string; seenAt?: string } | undefined }): boolean => !!t.watched?.newsAt && t.watched.newsAt > (t.watched.seenAt ?? '');

/** From when what is on it is new to him, while its dot is lit; null: nothing is. */
export function newsSince(t: { watched?: { newsAt?: string; seenAt?: string } | undefined }): string | null {
  const w = t.watched;
  if (!w || !hasWatchNews(t)) return null;
  const filed = filedFrom(w.newsAt!);
  return w.seenAt && w.seenAt < filed ? w.seenAt : filed;
}
