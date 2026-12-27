/**
 * The cards of a task's own Threads as the user reads them, beside its status line. A correction of an ask with no
 * thread named was checked against the status line alone, one sentence, while the session had put the full words, the
 * link and the buttons on a card of its Threads (2026-12-27 audit: three corrections were called not carried out, nine
 * things of them, and every one stood on such a card). So whoever reads what a task asks him reads both. Its own
 * Threads only: a card of its lead is the lead's words, told to a task only where it may see them (same-ask-tree.ts).
 */
import { asRead, cardText, threadCardText, type ReflectionThread } from './candidates.js';
import { clip } from './context.js';

const CARDS_MAX = 4;
const CARD_MAX = 2500;

/** It waits on him: in needs, or with a decision left open under newer words (2026-12-27: read by its state alone, such a card counted as one he is done with). Pure. */
export const waitsOnHim = (th: ReflectionThread): boolean => threadCardText(th) !== null;

/** The task's cards that wait on him, and with `since` the ones written after it too, newest first. One with no words of its own shows another place's, read there. */
export async function ownCardsOf(taskId: string, readThreads: (taskId: string) => Promise<ReflectionThread[]>, opts: { since?: string; /** Threads read already. */ except?: readonly string[] } = {}): Promise<ReflectionThread[]> {
  return (await readThreads(taskId).catch(() => [] as ReflectionThread[]))
    .filter((th) => !opts.except?.includes(th.id) && !!th.reply?.trim() && (waitsOnHim(th) || (!!opts.since && (th.replyAt ?? '') > opts.since)))
    .sort((a, b) => (b.replyAt ?? '').localeCompare(a.replyAt ?? ''))
    .slice(0, CARDS_MAX);
}

/** One of them as text: its words, and its buttons while it waits on him; words written after a decision it keeps come with it. Pure. */
export function ownCardText(th: ReflectionThread): string {
  const waits = waitsOnHim(th);
  const read = waits ? asRead(th) : th;
  const head = `Thread card "${th.title}" (waits on the user${waits ? '' : ' no more'}${read.replyAt ? `, written ${read.replyAt}` : ''}):`;
  const words = clip(read.reply?.trim() ?? '', CARD_MAX);
  if (!waits) return `${head}\n${words}`;
  const newer = th.kept && th.reply?.trim() && th.reply !== read.reply ? `\nWritten on it since${th.replyAt ? `, ${th.replyAt}` : ''}: ${clip(th.reply.trim(), CARD_MAX)}` : '';
  return `${cardText(head, words, read.options)}${newer}`;
}
