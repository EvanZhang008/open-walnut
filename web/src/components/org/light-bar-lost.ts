/**
 * "1 not sent" on the bar over lighter cards (ThreadLightBar.tsx): the messages of his that did not go (not-sent.ts), each gone to in
 * turn, down the page. The words are in their field and its Retry and Dismiss under it (NotSentRow.tsx), so a press reads and sends
 * nothing: it brings that field under the bar, with the Request it is of over it where both fit.
 */
import { landOn, offOf, type Landing, type LightSweep } from './light-bar-land';
import type { NotSent } from './not-sent';
import { sweepFrameOf } from './thread-sweep-frame';

/** The thread of the list the words for `thread` are on: itself, or the one it was merged into. */
export const rowOfLost = (rows: LightSweep['rows'] | undefined, thread: string): string | undefined => (rows?.find((t) => t.id === thread) ?? rows?.find((t) => t.was?.includes(thread)))?.id;

const fields = (root: Element): HTMLElement[] => [...root.querySelectorAll<HTMLElement>('[data-not-sent]')].filter((el) => !el.closest('[data-copy]') && el.getClientRects().length > 0);

/** The one after `last`, round again: those drawn down the page, then those of cards not drawn yet (`el` null). */
export function nextLost(root: Element, lost: readonly NotSent[], last: string | null): { lost: NotSent; el: HTMLElement | null } | null {
  const drawn = fields(root).flatMap((el) => { const of = lost.find((x) => x.draft === el.dataset.notSent); return of ? [{ lost: of, el: el as HTMLElement | null }] : []; });
  const all = [...drawn, ...lost.filter((x) => !drawn.some((d) => d.lost === x)).map((x) => ({ lost: x, el: null }))];
  return all.length ? all[(all.findIndex((x) => x.lost.draft === last) + 1) % all.length]! : null;
}

/** It is over what he sees. */
export const lostIsUp = (root: HTMLElement, lost: readonly NotSent[], last: string | null): boolean => { if (!lost.length) return false; const el = nextLost(root, lost, last)?.el; return !!el && offOf(root, el) < -4; };

/** To it. One drawn takes no focus from the bar: the card's keys would act on what the card has to read. */
export function goToLost(l: LightSweep, root: HTMLElement, { lost, el }: { lost: NotSent; el: HTMLElement | null }): void {
  const thread = rowOfLost(l.rows, lost.thread), of = l.sweep.of, card = thread && (l.sweep.order.find((x) => (of?.[x] ?? x) === thread) ?? thread);
  const to: Landing = { id: card ?? '', find: () => (el?.isConnected ? el : fields(root).find((x) => x.dataset.notSent === lost.draft) ?? (card ? sweepFrameOf(root, card) : null)), landed: () => {}, end: () => {} };
  if (el) landOn(root, to);
  else if (card) l.go(card, to);
}
