/**
 * The order of a view that shows one thread at a time: decide one, and the next is there.
 *
 * Only his own press moves it. News of the server's is taken in around the card on show: a new
 * thread goes last, one handled elsewhere leaves the queue, and the one he is reading stays until he
 * acts on it or steps away, whatever became of it. Once he finished them all, a new one waits behind
 * a press (`rest`), so an empty view never turns into a card under his eyes. Pure.
 */
export interface CardQueue {
  /** The threads still his, in the order he meets them. */
  ids: readonly string[];
  /** The one on show; null: none, he is through (`rest`) or there was nothing. */
  at: string | null;
}

export interface QueuedThread { id: string; /** It asks him a decision; else words to read. */ decides: boolean }

/** As it opens: what he decides first, then what he reads, each in the list's own order; at `from` when that is still there. */
export function openQueue(threads: readonly QueuedThread[], from?: string | null): CardQueue {
  const ids = [...threads.filter((t) => t.decides), ...threads.filter((t) => !t.decides)].map((t) => t.id);
  return { ids, at: from && ids.includes(from) ? from : ids[0] ?? null };
}

/** The list changed. `answered`: what he dealt with here and the server may still list. */
export function takeIn(q: CardQueue, threads: readonly QueuedThread[], answered: ReadonlySet<string>): CardQueue {
  const his = new Set(threads.filter((t) => !answered.has(t.id)).map((t) => t.id));
  const ids = q.ids.filter((id) => id === q.at || his.has(id));
  const added = openQueue(threads.filter((t) => his.has(t.id) && !q.ids.includes(t.id))).ids;
  if (!added.length && ids.length === q.ids.length) return q;
  return { ids: [...ids, ...added], at: q.at };
}

/** He dealt with the one on show: the next one, from the first again after the last, or none. */
export function dealtWith(q: CardQueue): CardQueue {
  if (!q.at) return q;
  const i = q.ids.indexOf(q.at);
  const ids = q.ids.filter((id) => id !== q.at);
  return { ids, at: ids[i] ?? ids[0] ?? null };
}

/** Another one, this one left as it is. */
export function stepTo(q: CardQueue, by: 1 | -1): CardQueue {
  if (!q.at || q.ids.length < 2) return q;
  const i = q.ids.indexOf(q.at);
  return { ids: q.ids, at: q.ids[(i + by + q.ids.length) % q.ids.length]! };
}

/** He took it back: it is on show again, and the one he was on comes right after it. */
export function takenBack(q: CardQueue, id: string): CardQueue {
  const ids = q.ids.filter((x) => x !== id);
  const i = q.at && q.at !== id ? ids.indexOf(q.at) : 0;
  return { ids: [...ids.slice(0, i), id, ...ids.slice(i)], at: id };
}

/** What he sent on it did not go (a voice that is no words): the next one he meets, never in place of the one he is on. */
export function comesBack(q: CardQueue, id: string): CardQueue {
  if (id === q.at) return q;
  const ids = q.ids.filter((x) => x !== id);
  const i = q.at ? ids.indexOf(q.at) + 1 : 0;
  return { ids: [...ids.slice(0, i), id, ...ids.slice(i)], at: q.at };
}

/** Threads that came after he was through: behind a press (`goOn`). */
export const rest = (q: CardQueue): number => (q.at ? 0 : q.ids.length);
export const goOn = (q: CardQueue): CardQueue => (q.at ? q : { ids: q.ids, at: q.ids[0] ?? null });
/** "3 / 84". */
export const placeOf = (q: CardQueue): { at: number; of: number } | null => (q.at ? { at: q.ids.indexOf(q.at) + 1, of: q.ids.length } : null);
