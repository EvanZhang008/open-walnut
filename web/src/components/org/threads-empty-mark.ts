/**
 * The empty line of a Threads pane says so on the boxes that change with it: the pane, its column and the
 * session's split carry `data-threads-empty` while the line is drawn and the pane holds no card (one still
 * leaving counts), and web/src/styles/session-threads.css narrows them by it. The line does the looking, so a
 * pane with cards does none: asked by a `:has()` instead, every part of a card that came or went styled the
 * whole session panel again (tests/web/css-has-invalidation-ratchet.test.ts, shape 5).
 */
import { useLayoutEffect, type RefObject } from 'react';

const MARK = 'data-threads-empty';

/** The pane `line` stands in, with the column and the split it narrows when it stands beside a chat. */
function boxesOf(line: Element): { pane: Element; all: Element[] } | null {
  const pane = line.closest('.session-threads-pane');
  if (!pane) return null;
  const col = pane.parentElement, split = col?.parentElement;
  const beside = col?.classList.contains('session-panel-diff-col') && split?.classList.contains('session-panel-split');
  return { pane, all: beside ? [pane, col, split] : [pane] };
}

/** Marks the boxes around the empty line `ref` for as long as it is drawn and no card stands beside it. */
export function useThreadsEmptyMark(ref: RefObject<HTMLElement | null>): void {
  useLayoutEffect(() => {
    const at = ref.current && boxesOf(ref.current);
    if (!at) return;
    const say = () => { const empty = !at.pane.querySelector('.org-thread'); for (const box of at.all) box.toggleAttribute(MARK, empty); };
    say();
    // A card that fades out over the line, or comes in before it goes.
    const watch = new MutationObserver(say);
    watch.observe(at.pane, { childList: true, subtree: true });
    return () => { watch.disconnect(); for (const box of at.all) box.removeAttribute(MARK); };
  }, [ref]);
}
