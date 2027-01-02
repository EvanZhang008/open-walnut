/**
 * The thread cards a Threads view's search found (experiment threads_search). A search works as a filter
 * on the view, as in Tasks: the cards stay cards, only the matching ones show, and they are ranked.
 * The search's layer shows, in the answer's order, the real card of each hit
 * this view holds, the searched words marked on the card's own text (threads-found-marks.ts: painted
 * ranges, the card's DOM untouched). A card that shows none of them (the match is in a message under
 * its folded Conversation) has one quiet line above it with the words around the match.
 *
 * The cards are the list's own: OrgThreadsCards renders this with its `card` closure, so each found
 * card has the list's context (its stay after a press, the layers, the tasks at work, the words its
 * session writes, the chat beside it) and every control on it works. They are drawn through a portal
 * into the layer's slot (ThreadsViewSearch.tsx ThreadsSearchHost), never inside the list: the list
 * beneath stays mounted and untouched, since its hold, feed, stay and leave-motion hooks read a card
 * leaving a group as an event. Two cards of one thread on a page is a state the cards already know
 * (the top of a chat draws a second one).
 *
 * For assistive tech the hits are one ordered list (their rank), each item holding its line, when it
 * has one, and its card in a list of its own, so a line is never read apart from its card. A hit
 * whose card draws nothing (he just took it away) shows nothing, its line neither.
 *
 * Only this component reads the context, never the list: an answer that lands draws the found cards,
 * not the whole list and every card in it.
 */
import { createContext, useContext, useLayoutEffect, useState, type MouseEventHandler, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { OrgThread } from '@/api/org-threads';
import { HighlightedTitle } from '@/components/common/HighlightedText';
import { matchWordsOf, threadHitKey, type ThreadHitRow } from '@/components/tasks/thread-search-hits';
import { plainSnippet } from '@/utils/plain-snippet';
import { clearFoundMarks, markFoundCards, sameFoundMarks, type FoundHitMark } from './threads-found-marks';
import { threadOfHit } from './threads-view-search';
import { COVER_LIST_PROPS } from './leave-motion-names';

/**
 * What the search's host hands the list it wraps: where the found cards go (the layer's slot, null
 * while the layer does not show them), the hits to draw as cards in rank order, and the words they
 * answer. Made again only when an answer lands or the layer shows or hides, never per keystroke.
 */
export interface ThreadsFoundSlot {
  slot: HTMLElement | null;
  rows: readonly ThreadHitRow[] | null;
  /** The threads of hits the list does not hold: closed past their week (named-threads.ts). */
  past?: readonly OrgThread[];
  query: string;
}

export const ThreadsFoundContext = createContext<ThreadsFoundSlot | null>(null);

const NO_MARKS: ReadonlyMap<string, FoundHitMark> = new Map();

/**
 * Each hit's mark, read from the cards as they are drawn in `slot` (threads-found-marks.ts), and the
 * searched words painted on them. Read before the first paint (no line ever flashes above a card
 * that shows its match), then again when the cards' text changes: one pass per animation frame,
 * however many changes. The paint goes when the layer does.
 */
function useFoundMarks(slot: HTMLElement | null, rows: readonly ThreadHitRow[] | null, query: string): ReadonlyMap<string, FoundHitMark> {
  const [marks, setMarks] = useState(NO_MARKS);
  useLayoutEffect(() => {
    if (!slot || !rows?.length) return;
    const owner = {};
    let frame = 0;
    const pass = () => {
      frame = 0;
      const next = markFoundCards(owner, slot, query);
      setMarks((was) => (sameFoundMarks(was, next) ? was : next));
    };
    pass();
    const later = () => { if (!frame) frame = requestAnimationFrame(pass); };
    const seen = typeof MutationObserver === 'undefined' ? null : new MutationObserver(later);
    // The cards' words and what a fold shows or hides of them.
    seen?.observe(slot, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['hidden', 'class', 'open'] });
    return () => {
      seen?.disconnect();
      if (frame) cancelAnimationFrame(frame);
      clearFoundMarks(owner);
    };
  }, [slot, rows, query]);
  return marks;
}

/**
 * `card`: the list's own card of a thread, drawn as one outside the list (not focused, not `inList`).
 * `onClick`: the list's click on a task pill, which the portal's own root takes here (the cards are
 * outside the list's root, so its keys and its hold never read a press on a found card as the list's).
 */
export function ThreadsFound({ node, threads, card, onClick }: {
  node: string | undefined;
  threads: readonly OrgThread[] | null;
  card: (t: OrgThread) => ReactNode;
  onClick?: MouseEventHandler<HTMLElement>;
}) {
  const found = useContext(ThreadsFoundContext);
  const slot = found?.slot ?? null;
  const rows = found?.rows ?? null;
  const query = found?.query ?? '';
  const marks = useFoundMarks(slot, rows, query);
  if (!node || !slot || !rows?.length) return null;
  const words = matchWordsOf(query);
  return createPortal(
    <ol className="org-thread-list threads-found-hits" {...COVER_LIST_PROPS} data-testid="threads-found-list" onClick={onClick}>
      {rows.map((r) => {
        const t = threadOfHit(r, node, threads) ?? threadOfHit(r, node, found?.past ?? null);
        if (!t) return null;
        const key = threadHitKey(r);
        const mark = marks.get(key);
        const snippet = mark === 'why' ? plainSnippet(r.snippet) : '';
        return (
          <li key={key} className="threads-found-hit" data-testid="threads-found-hit" data-found-thread={t.id} data-found-hit={key} hidden={mark === 'gone'}>
            {snippet && <p className="threads-found-why" data-testid="threads-found-why"><HighlightedTitle text={snippet} query={query} tokens={words} /></p>}
            <ul className="org-thread-list" {...COVER_LIST_PROPS}>{card(t)}</ul>
          </li>
        );
      })}
    </ol>,
    slot,
  );
}
