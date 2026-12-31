/**
 * The red dot of a watched thread, as its card's marks say it (the keys in the bar over the Threads list, web ThreadWatchBar.tsx):
 * something was written on it for the reader since it was last seen. The marks are stamped by the store (thread-watch-stamp.ts).
 */
/** Its dot is lit. */
export const hasWatchNews = (t: { watched?: { newsAt?: string; seenAt?: string } | undefined }): boolean => !!t.watched?.newsAt && t.watched.newsAt > (t.watched.seenAt ?? '');

/** A message is new on it, not its latest line alone: the card has it to show. */
export const newsHasWords = (t: { watched?: { newsAt?: string; newsFrom?: string; seenAt?: string } | undefined }): boolean => hasWatchNews(t) && !!t.watched?.newsFrom;

/** Words filed with a write may say a time a little before it. */
export const filedFrom = (at: string): string => new Date(Date.parse(at) - 60_000).toISOString();

/**
 * From when what is on it is unread, while its dot is lit: the time its first new words say (that time included); null: nothing is.
 * With none new but its latest line, and in a record from before `newsFrom`, its two marks say it, up to a minute too early: a card opened again within
 * that minute can stand at words already read, with the newest below its end.
 */
export function newsSince(t: { watched?: { newsAt?: string; newsFrom?: string; seenAt?: string } | undefined }): string | null {
  const w = t.watched;
  if (!w || !hasWatchNews(t)) return null;
  if (w.newsFrom) return w.newsFrom;
  const filed = filedFrom(w.newsAt!);
  return w.seenAt && w.seenAt < filed ? w.seenAt : filed;
}
