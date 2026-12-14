/**
 * A read of the page's boxes run once the frame has laid them out, before it paints: in the frame's
 * ResizeObserver delivery of <html>, the shallowest box there is.
 *
 * A read inside a commit (a layout effect, or a microtask after it) lays out everything the commit
 * changed before the frame's own layout does, and again after every write that comes before the next
 * read: on a page drawn whole, the Org page on every visit, those reads laid the new page out several
 * times inside its commit (2026-12-12, WebKit). Here the frame's layout is done, so a read costs
 * little. A write still lands before the paint: the browser lays out what it moved and delivers the
 * observers of those boxes in the same frame. <html> is delivered in the first pass, so every box a
 * write moves is deeper than the shallowest box delivered, and none is left undelivered
 * ("ResizeObserver loop completed with undelivered notifications", frame-later.ts). Nothing else in
 * the page observes <html>.
 *
 * What a write may move is laid out by then, so it is for what starts from a value it already has
 * (a height or a fit kept from the last time it was drawn, kept-fit.ts) and only confirms it here: a
 * box whose first value is read here is drawn without it until this delivery, and a scroll a browser
 * keeps (WebKit reverts a scroll written inside an observer's delivery) is placed by the old one.
 *
 * A read phase: `read` writes nothing, and what it would write goes to `write`, with what it read
 * (undefined: nothing to write). Every read of a delivery runs first, in the order asked, then the
 * writes, so the page is laid out once for all the reads, and once more before the paint for what
 * the writes moved. tests/web/resize-observer-writes-ratchet.test.ts reads each caller's `read` for
 * a write, and lists each caller that hands a `write`, with why its boxes are deeper than <html>.
 * Only these reads come before these writes: an observer of the same pass made after this one's runs
 * after them (a box it reads that they moved is laid out again then).
 * One asked inside a delivery runs in that same delivery, after the others. One asked inside a frame
 * callback or another observer's delivery waits for the next frame's. One that throws is logged and
 * the rest still run.
 * Without ResizeObserver or frames (tests, an old engine) they run in a microtask.
 */
import { log } from '@/utils/log';

interface Ask { read: () => unknown; write?: (value: never) => void }

let due: Ask[] = [];
let observer: ResizeObserver | null = null;
let running = false;

function attempt<T>(run: () => T): T | undefined {
  try {
    return run();
  } catch (err) {
    log.warn('after-layout', 'a read or write after the frame layout threw', { error: String(err) });
    return undefined;
  }
}

function runDue(): void {
  running = true;
  try {
    while (due.length > 0) {
      const asks = due;
      due = [];
      const values = asks.map(({ read }) => attempt(read));
      asks.forEach(({ write }, i) => {
        const value = values[i];
        if (write && value !== undefined) attempt(() => (write as (v: unknown) => void)(value));
      });
    }
  } finally {
    running = false;
  }
}

/** Tests only: how many asks wait for the next delivery. */
export function __afterLayoutDue(): number {
  return due.length;
}

export function afterLayout<T>(read: () => T | undefined, write?: (value: T) => void): void {
  due.push({ read, write: write as Ask['write'] });
  // Asked inside a delivery: its loop above picks this one up. Asked again before the frame: that
  // frame's delivery is already asked for.
  if (running || due.length > 1) return;
  if (typeof ResizeObserver === 'undefined' || typeof requestAnimationFrame === 'undefined' || typeof document === 'undefined' || !document.documentElement) {
    queueMicrotask(runDue);
    return;
  }
  observer ??= new ResizeObserver(() => {
    observer?.unobserve(document.documentElement);
    runDue();
  });
  // Observed afresh, <html> is delivered in that frame's first pass whatever its size did. Observed
  // from a frame callback, which runs before the frame's layout: asked inside another observer's
  // delivery (a commit React runs in a microtask there), <html> observed at once would sit no deeper
  // than the boxes already delivered and be left undelivered; from the frame callback it waits for
  // the next frame instead.
  requestAnimationFrame(() => {
    const html = document.documentElement;
    observer?.unobserve(html);
    observer?.observe(html);
  });
}
