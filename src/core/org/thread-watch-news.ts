/**
 * The red dot of a watched thread, as its card's marks say it (his keys in the bar over the Threads list, web ThreadWatchBar.tsx):
 * something was written on it for him since he last saw it. The marks are stamped by the store (thread-watch-stamp.ts).
 */
/** Its dot is lit. */
export const hasWatchNews = (t: { watched?: { newsAt?: string; seenAt?: string } | undefined }): boolean => !!t.watched?.newsAt && t.watched.newsAt > (t.watched.seenAt ?? '');

/** Words filed with a write may say a time a little before it. */
export const filedFrom = (at: string): string => new Date(Date.parse(at) - 60_000).toISOString();

/** From when what is on it is new to him, while its dot is lit; null: nothing is. */
export function newsSince(t: { watched?: { newsAt?: string; seenAt?: string } | undefined }): string | null {
  const w = t.watched;
  if (!w || !hasWatchNews(t)) return null;
  const filed = filedFrom(w.newsAt!);
  return w.seenAt && w.seenAt < filed ? w.seenAt : filed;
}
