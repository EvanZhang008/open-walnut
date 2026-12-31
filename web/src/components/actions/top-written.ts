/**
 * What the levels of a fit write on the card above a chat (SessionActionStrip useTopRoom: floorWords, floorBoxes, giveWay), read and
 * put back. A level is measured on what the one before it left (a block's floor goes by the floors inside it), so what it comes to is
 * the same again only from the same start: the fit keeps each level's answer under that start, and the page need not show it again.
 *
 * What is put back is what was written, to the last digit. A style answers a length as text of six digits (116.3125px reads
 * 116.312px, Chromium), and the card put back from that stands 1/64 px lower than the one measured: the length is asked for as a number.
 *
 * Guard: tests/e2e/browser/top-fit-cost.spec.ts.
 */
import { OPTIONS_BLOCK } from './top-give-way';
import { TOP_WORD_BLOCKS_SELECTOR } from '@/components/org/top-word-blocks';

export interface Written { key: string; css: ReadonlyArray<readonly string[]>; counts: readonly boolean[]; scrolls: readonly number[]; end: string }
const WRITTEN = ['min-height', 'max-height', '--ask-card-floor'] as const;
/** Where the card's end leaves the rows held there (top-give-way.ts scrollAsOne): only a level that is one scroller reads it, and writes it first. */
const ONE_END = '--one-end';

/** What `p`'s own style holds for `name`, as it was written: a length by its number, a variable by its text, which the browser keeps whole. */
export function asWritten(p: HTMLElement, name: string): string {
  const length = name.startsWith('--') ? undefined : p.attributeStyleMap?.get(name);
  return length && length instanceof CSSUnitValue && length.unit === 'px' ? `${length.value}px` : p.style.getPropertyValue(name);
}

/** `exact`: whether this browser answers a length by its number. Where it does not, nothing read here may be put back. */
export function writtenOn(top: HTMLElement): { exact: boolean; read: () => Written; write: (w: Written, over: Written) => void } {
  const parts = [...top.querySelectorAll<HTMLElement>(`.top-thread-list :is(${TOP_WORD_BLOCKS_SELECTOR}, ${OPTIONS_BLOCK}, .ask-card, .org-thread-boxes-ground, textarea), .top-thread-list > .org-thread`)];
  const card = top.querySelector<HTMLElement>('.top-thread-list > .org-thread');
  const read = (): Written => {
    const css = parts.map((p) => WRITTEN.map((name) => asWritten(p, name)));
    const counts = parts.map((p) => p.dataset.counts !== undefined), scrolls = parts.map((p) => p.scrollTop);
    return { key: JSON.stringify([css, counts, scrolls]), css, counts, scrolls, end: card ? asWritten(card, ONE_END) : '' };
  };
  /** `w` over what the page has, `over`: nothing is read for it. */
  const write = (w: Written, over: Written) => {
    parts.forEach((p, i) => {
      WRITTEN.forEach((name, k) => { const v = w.css[i]![k]!; if (v !== over.css[i]![k]) { if (v) p.style.setProperty(name, v); else p.style.removeProperty(name); } });
      if (w.counts[i] !== over.counts[i]) { if (w.counts[i]) p.dataset.counts = ''; else delete p.dataset.counts; }
    });
    if (w.end !== over.end) card?.style.setProperty(ONE_END, w.end);
    parts.forEach((p, i) => { if (w.scrolls[i] !== over.scrolls[i]) p.scrollTop = w.scrolls[i]!; });
  };
  return { exact: top.attributeStyleMap !== undefined, read, write };
}

/** All a fit writes, as it stands: one that began with the same and ended with it comes to it again. */
export function writes(top: HTMLElement): string {
  const { key, end } = writtenOn(top).read();
  const marks = [...top.attributes].filter((a) => a.name !== 'style').map((a) => `${a.name}=${a.value}`).sort().join(' ');
  return `${marks} ${[...top.style].map((n) => `${n}:${asWritten(top, n)}`).sort().join(' ')} ${end} ${key}`;
}
