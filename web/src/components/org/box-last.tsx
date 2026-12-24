/**
 * The mark before a message's last row (its status, Reply, Acknowledge). That row stands on the card's own last
 * row while the message is longer than the list, but only once the answer he acknowledges has begun to show: under
 * four messages of his in one Request it stood over none of it, and asked him to say he had read what was still
 * below (2026-12-24). `--answer-from` on the box says how far down that answer starts (thread-keys-below.css holds
 * the row under it); the box keeps its height whatever it says.
 */
import { memo, useEffect, useRef } from 'react';

/** The words of an answer: not his own bubbles, and not a message he has read already. */
const ANSWERS = '[data-testid="org-thread-reply"], [data-testid="org-thread-live"]';

function sayFrom(box: HTMLElement): void {
  const answer = [...box.querySelectorAll<HTMLElement>(ANSWERS)].find((el) => !el.closest('.is-read, [data-read]'));
  const from = answer ? Math.round(answer.getBoundingClientRect().top - box.getBoundingClientRect().top) : 0;
  const says = from > 0 ? `${from}px` : '';
  if (box.style.getPropertyValue('--answer-from') !== says) box.style.setProperty('--answer-from', says);
}

/** One watch for every box: read after layout and before the paint, all in one pass. */
let sizes: ResizeObserver | null = null;
const watch = (box: HTMLElement): (() => void) => {
  if (typeof ResizeObserver === 'undefined') return () => {};
  const on = (sizes ??= new ResizeObserver((entries) => { for (const e of entries) sayFrom(e.target as HTMLElement); }));
  on.observe(box);
  return () => on.unobserve(box);
};

/** It takes nothing from its card, so no write on the card draws it again. */
export const BoxLast = memo(function BoxLast() {
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    const box = ref.current?.closest<HTMLElement>('.org-thread-box');
    return box ? watch(box) : undefined;
  }, []);
  return <i ref={ref} className="org-thread-box-last" aria-hidden="true" />;
});
