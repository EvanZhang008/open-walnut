/**
 * "1 new" in the head of a card, on both looks of it: an answer came that he has not had on his screen. A press goes to it. In a list with the
 * lighter bar that bar says it, as one key "New" for the whole list (ThreadLightBar.tsx), and no head does: the key keeps its place there, unseen, and the bar presses it. On the lighter
 * card (threads_light_card) one that comes while he has the card in sight is not even drawn before that press (news-later.ts,
 * useNewsLater.ts); one that is drawn is counted till a line of it has been in his sight (had-on-screen.ts). With nothing new it is the
 * card's place on the page and draws nothing. Where it stands is read from the head (news-seat.ts): a place nothing else has. The bar's keys come to it as they come to an answer (light-bar-land.ts): HOLDS says of what kinds it holds.
 */
import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { frameLater } from '@/utils/frame-later';
import { STAY_LIVE } from '@/utils/stay-live';
import { newsWords } from './news-later';
import { headOf, seatNews, unseat } from './news-seat';
import { whenPinned } from './pinned-line';
import { newsHeard, useCardNews } from './useNewsLater';

export const HOLDS = 'data-news-holds';
/** On a list whose bar says what is new in it (useLightBar.ts): the heads in it say nothing of it (thread-light-foot.css). */
export const NEWS_IN_BAR = 'data-news-in-bar';
/** Every card something new came on, by the place of its key, and the first of it that is drawn. */
const withNews = new Map<HTMLElement, () => HTMLElement | null>();
/** Something new stands on the card of `seat`, till the call it returns. */
export function hasNews(seat: HTMLElement, drawn: () => HTMLElement | null): () => void {
  withNews.set(seat, drawn);
  return () => { withNews.delete(seat); };
}

/** The key itself: a red dot where some of it is his to read or decide, and how many came. */
export function NewsFace({ words, dot, onShow, testId, holds }: { words: string; dot: boolean; onShow: () => void; testId: string; holds?: string }) {
  return (
    <span className="light-news-face"><button type="button" className="btn btn-link btn-sm btn-link-strong light-news-key" data-testid={testId} {...(holds ? { [HOLDS]: holds } : {})} title="Show it" {...STAY_LIVE} onClick={(e) => { e.stopPropagation(); onShow(); }}>{dot && <i className="task-unread-dot" aria-hidden="true" />}<NewsWords words={words} /></button></span>
  );
}

/** "1 new", and what more it says: that part is only heard where the head has room for the number alone. */
function NewsWords({ words }: { words: string }) {
  const more = words.indexOf(',');
  return more < 0 ? <>{words}</> : <span>{words.slice(0, more)}<span className="light-news-more">{words.slice(more)}</span></span>;
}

/** The key at a free place of its head while `on`: at every draw, and as the head changes its width, its words or how much of it is pinned. */
function useSeat(at: RefObject<HTMLElement | null>, on: boolean): void {
  useLayoutEffect(() => { const seat = at.current, head = on && seat ? headOf(seat) : null; if (seat && head) seatNews(seat, head); });
  useLayoutEffect(() => {
    const seat = at.current, head = on && seat ? headOf(seat) : null;
    if (!seat || !head) return undefined;
    const later = frameLater(() => seatNews(seat, head)), size = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(later);
    // Not its own words: the seat's draw above puts it in its place already.
    const said = typeof MutationObserver === 'undefined' ? null : new MutationObserver((all) => { if (all.some((x) => !seat.contains(x.target))) later(); });
    size?.observe(head);
    said?.observe(head, { childList: true, characterData: true, subtree: true });
    const pin = whenPinned(head, later);
    return () => { size?.disconnect(); said?.disconnect(); pin(); later.cancel(); unseat(head); };
  }, [on]); // eslint-disable-line react-hooks/exhaustive-deps -- the seat's own node
}

export function NewsKey({ thread, ids = null }: { thread: string; ids?: ReadonlySet<string> | null }) {
  const at = useRef<HTMLSpanElement>(null), { n, decide, his, behind, show, drawn } = useCardNews(thread, ids, at), words = newsWords(n, decide), dot = his > 0;
  useEffect(() => { for (const fn of [...newsHeard]) fn(); }, [words, dot]);
  useSeat(at, n > 0);
  const first = useLeanCallback(() => drawn(), []);
  useEffect(() => (at.current && n ? hasNews(at.current, first) : undefined), [n > 0]); // eslint-disable-line react-hooks/exhaustive-deps -- while it has some
  return (
    <span ref={at} className="light-news" aria-live="polite" data-shown={n ? '' : undefined}>
      {n > 0 && <NewsFace words={words} dot={dot} onShow={show} testId="thread-light-news" holds={behind.his ? (behind.decide === behind.his ? 'decide' : behind.decide ? 'decide read' : 'read') : undefined} />}
    </span>
  );
}

/** Where what is new in the list `root` stands: the next one down the page from `line` (px on the screen), else the first of those over it. One not drawn yet stands on a card he has in sight, so it is never over him. */
export function nextNews(root: Element, line: number): { up: boolean; show: () => void } | null {
  type At = { seat: HTMLElement; y: number };
  let under: At | undefined, over: At | undefined;
  for (const [seat, drawn] of withNews) {
    if (!root.contains(seat) || seat.closest('[data-copy]')) continue;
    const el = drawn(), y = el ? el.getBoundingClientRect().top : Math.max(line, seat.getBoundingClientRect().top);
    if (y < line) { if (!over || y < over.y) over = { seat, y }; } else if (!under || y < under.y) under = { seat, y };
  }
  const to = under ?? over;
  return to ? { up: !under, show: () => { to.seat.querySelector<HTMLElement>('button')?.click(); } } : null;
}
