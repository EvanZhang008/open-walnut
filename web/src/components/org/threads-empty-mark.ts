/**
 * The empty line of a Threads pane says so on the boxes that change with it: the pane, its column and the
 * session's split carry `data-threads-empty` while the line is drawn and the pane holds no card (one still
 * leaving counts), and web/src/styles/session-threads.css narrows them by it. Only a pane whose line is drawn
 * is looked at: asked by a `:has()` instead, every part of a card that came or went styled the whole session
 * panel again (tests/web/css-has-invalidation-ratchet.test.ts, shape 5).
 *
 * The list looks, not the line. A card that fades out is back in the page only once the list's close motion ran
 * (useLeaveMotion), which is after the line's own effects: marked there, the chat beside the pane was laid out
 * wider for a moment, and a reader near its end lost his place (review r1). So the list calls this hook right
 * after that motion and before anything of it reads where the cards stand (useThreadsHold).
 */
import { useLayoutEffect, useState, type RefCallback } from 'react';

const MARK = 'data-threads-empty';

/** The pane `line` stands in, with the column and the split it narrows when it stands beside a chat. */
function boxesOf(line: Element): { pane: Element; all: Element[] } | null {
  const pane = line.closest('.session-threads-pane');
  if (!pane) return null;
  const col = pane.parentElement, split = col?.parentElement;
  const beside = !!col?.classList.contains('session-panel-diff-col') && !!split?.classList.contains('session-panel-split');
  return { pane, all: beside ? [pane, col!, split!] : [pane] };
}

interface EmptyMark { ref: RefCallback<HTMLElement>; look: () => void }

function emptyMark(): EmptyMark {
  let line: HTMLElement | null = null, at: ReturnType<typeof boxesOf> = null, watch: MutationObserver | null = null;
  const say = () => { if (at) { const empty = !at.pane.querySelector('.org-thread'); for (const box of at.all) box.toggleAttribute(MARK, empty); } };
  const mark: EmptyMark = {
    // Its end runs as React takes the line out, before the cards that came in its place are measured.
    ref: (el) => {
      line = el;
      // A development build takes a new line's ref away and gives it again (StrictMode) with no draw of the list
      // after it, so the mark was gone a frame later: once the commit is over, look for the line that still stands.
      queueMicrotask(() => { if (line === el) mark.look(); });
      return () => { watch?.disconnect(); for (const box of at?.all ?? []) box.removeAttribute(MARK); line = at = watch = null; };
    },
    look: () => {
      // A card the close motion takes out by itself, at the end of its fade. Where nothing can watch, each draw of the list still looks.
      if (line && !at && (at = boxesOf(line)) && typeof MutationObserver !== 'undefined') {
        watch = new MutationObserver(say);
        watch.observe(at.pane, { childList: true, subtree: true });
      }
      say();
    },
  };
  return mark;
}

/** For the list that may draw the empty line: the ref the line takes (ThreadsEmpty). Called after useLeaveMotion, before useThreadsHold. */
export function useThreadsEmptyMark(): RefCallback<HTMLElement> {
  const [mark] = useState(emptyMark);
  useLayoutEffect(mark.look);
  return mark.ref;
}
