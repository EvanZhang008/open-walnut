/**
 * The marks behind the red dot of a watched thread (thread-watch-news.ts reads them). `watched.newsAt` is stamped by the one write
 * of a threads file (threads-store.ts mutateThreads), so every door that writes on a card counts; `watched.seenAt` when he opens it
 * in the bar (`watch_seen`), and here once nothing on it waits for him any more.
 *
 * News is what he would read: its latest line, its words, a decision put to him, an answer or a reply. What he does himself, a
 * read mark, a new place or state alone is none, nor are words a merge or a split only moved. What he does on the card, wherever he
 * does it (Acknowledge, a choice, a reply), puts the dot out with the last thing that waited for him there (2026-12-29: it stayed
 * lit after his Acknowledge), never with one of two; a message he puts aside until later waits no more, a card he snoozes does. An older version keeps both fields unread.
 */
import { waitingDecisions } from './thread-decision-waits.js';
import { answerTo, cardSays } from './thread-said.js';
import type { OrgThread, ThreadsFile } from './thread-types.js';
import { filedFrom, hasWatchNews } from './thread-watch-news.js';
import { unreadHere } from './unread-here.js';

/** Each thing he reads on the card, as it reads now: one that was not there before is news, one that went is not. */
const words = (tag: string, text: string | undefined): string[] => (text ? [`${tag} ${text}`] : []);
const said = (t: OrgThread): string[] => [
  ...words('latest', t.latest), ...words('reply', cardSays(t)?.text), ...words('needs', t.needsAt),
  // A question its task's report placed here (thread-report-ask.ts) waits on him with no word written on the card itself.
  ...(t.reportAsk ? [`asks ${t.reportAsk.id} ${t.reportAsk.explainedAt ?? t.reportAsk.at}`] : []),
  ...t.messages.flatMap((m) => [...words(`answer ${m.id}`, answerTo(m)?.text), ...(m.replies ?? []).map((r) => `under ${m.id} ${r.id ?? r.name} ${r.text}`)]),
];
const saysMore = (was: OrgThread, t: OrgThread): boolean => { const had = new Set(said(was)); return said(t).some((x) => !had.has(x)); };

/** Something on it waits for him: a message to read, or a decision to make. */
const waitsForHim = (t: OrgThread, at: string): boolean => !t.closed && (!!t.reportAsk || waitingDecisions(t).asked.length > 0 || unreadHere(t, Date.parse(at)).read.length > 0);

/**
 * `after`, with the marks of each watched thread this write put words on, or took the last thing off that waited for him; the same
 * object when there is none. `his`: he wrote it. Never for a write that only moves what is there (a merge, a split, their Undo). Pure.
 */
export function stampWatchNews(before: ThreadsFile, after: ThreadsFile, at: string, his = false): ThreadsFile {
  let changed = false;
  const threads = after.threads.map((t) => {
    if (!t.watched) return t;
    const was = before.threads.find((x) => x.id === t.id);
    // A thread that came in with its record (a move) brings its own marks.
    if (!was || was === t) return t;
    const news = !his && !t.closed && saysMore(was, t);
    if (!news && !(hasWatchNews(t) && waitsForHim(was, at) && !waitsForHim(t, at))) return t;
    changed = true;
    // Its first news here: what stood on it before that is not new to him, whenever he took it to watch.
    return { ...t, watched: { ...t.watched, ...(news ? { newsAt: at, seenAt: t.watched.seenAt ?? filedFrom(at) } : { seenAt: at }) } };
  });
  return changed ? { ...after, threads } : after;
}
