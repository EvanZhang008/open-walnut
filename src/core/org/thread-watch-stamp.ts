/**
 * The marks behind the red dot of a watched thread (thread-watch-news.ts reads them). `watched.newsAt` is stamped by the one write
 * of a threads file (threads-store.ts mutateThreads), so every door that writes on a card counts; `watched.seenAt` when he opens it
 * in the bar (`watch_seen`), and here once nothing new on it waits for him any more.
 *
 * News is what he would read: its latest line, its words, a decision put to him, an answer or a reply. What he does himself, a
 * read mark, a new place or state alone is none, nor are words a merge or a split only moved. What he does on the card, wherever he
 * does it (Acknowledge, a choice, a reply), puts the dot out with the last new thing that waited for him there, whatever older
 * stands unread beside it, never with one of two new ones; a message he puts aside until later waits no more, a card he snoozes does. An older version keeps both fields unread.
 */
import { waitingDecisions } from './thread-decision-waits.js';
import { answerTo, cardSays, markedAnswer } from './thread-said.js';
import type { OrgThread, ThreadsFile } from './thread-types.js';
import { filedFrom, hasWatchNews } from './thread-watch-news.js';
import { unreadHere } from './unread-here.js';

/** Each thing he reads on the card, as it reads now, and the time it says: one that was not there before is news, one that went is not. */
type Word = [text: string, at?: string];
const words = (tag: string, text: string | undefined, at?: string): Word[] => (text ? [[`${tag} ${text}`, at]] : []);
const said = (t: OrgThread): Word[] => {
  const card = cardSays(t), asks = t.reportAsk;
  return [
    ...words('latest', t.latest), ...words('reply', card?.text, card?.at), ...words('needs', t.needsAt, t.needsAt),
    // A question its task's report placed here (thread-report-ask.ts) waits on him with no word written on the card itself.
    ...(asks ? words(`asks ${asks.id}`, asks.explainedAt ?? asks.at, asks.explainedAt ?? asks.at) : []),
    ...t.messages.flatMap((m) => { const a = markedAnswer(m); return [...words(`answer ${m.id}`, answerTo(m)?.text, a?.at), ...(m.replies ?? []).flatMap((r) => words(`under ${m.id} ${r.id ?? r.name}`, r.text, r.at))]; }),
  ];
};
/**
 * What of it is new; null: nothing. `from`: the time the first of its new messages says, as the card draws it (`at`, not when it was
 * filed: a turn's words are filed seconds or minutes after they were said, and a mark by that time found none of them on the card;
 * 2026-12-29 review); none: only its latest line is new.
 */
function newOn(was: OrgThread, t: OrgThread): { from?: string } | null {
  const had = new Set(said(was).map(([text]) => text)), fresh = said(t).filter(([text]) => !had.has(text));
  const from = fresh.flatMap(([, when]) => (when ? [when] : [])).sort()[0];
  return fresh.length ? { ...(from ? { from } : {}) } : null;
}

/** Something new to him on it (said at `from` or later; '': whatever stands there) waits for him: a message to read, or a decision to make. One with no time on record counts. */
const waitsForHim = (t: OrgThread, at: string, from: string): boolean => {
  const fresh = (when: string | undefined): boolean => !when || when >= from;
  return !t.closed && ((!!t.reportAsk && fresh(t.reportAsk.explainedAt ?? t.reportAsk.at)) || waitingDecisions(t).asked.some(fresh) || unreadHere(t, Date.parse(at)).read.some((w) => fresh(w.at)));
};

/**
 * `after`, with the marks of each watched thread this write put words on, or took the last new thing off that waited for him; the same
 * object when there is none. `his`: he wrote it. Never for a write that only moves what is there (a merge, a split, their Undo). Pure.
 */
export function stampWatchNews(before: ThreadsFile, after: ThreadsFile, at: string, his = false): ThreadsFile {
  let changed = false;
  const threads = after.threads.map((t) => {
    if (!t.watched) return t;
    const was = before.threads.find((x) => x.id === t.id);
    // A thread that came in with its record (a move) brings its own marks.
    if (!was || was === t) return t;
    const news = !his && !t.closed ? newOn(was, t) : null;
    const since = t.watched.newsFrom ?? '';
    if (!news && !(hasWatchNews(t) && waitsForHim(was, at, since) && !waitsForHim(t, at, since))) return t;
    changed = true;
    // Lit already: from the first he has not seen, whichever of them was filed first (a turn's words can be filed after later ones).
    const from = [hasWatchNews(t) ? t.watched.newsFrom : undefined, news?.from].flatMap((x) => (x ? [x] : [])).sort()[0];
    // Its first news here: what stood on it before that is not new to him, whenever he took it to watch.
    const { newsFrom: _was, ...marks } = t.watched;
    return { ...t, watched: news ? { ...marks, newsAt: at, ...(from ? { newsFrom: from } : {}), seenAt: marks.seenAt ?? filedFrom(at) } : { ...t.watched, seenAt: at } };
  });
  return changed ? { ...after, threads } : after;
}
