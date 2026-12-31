/**
 * "1 new" in the head of a card, on both looks of it: an answer came that he has not had on his screen. A press goes to it. On the lighter
 * card (threads_light_card) one that comes while he has the card in sight is not even drawn before that press (news-later.ts,
 * useNewsLater.ts); one that is drawn is counted till a line of it has been in his sight (had-on-screen.ts). With nothing new it is the
 * card's place on the page and draws nothing. It has a seat of its own over the head's line, so it takes no room from it. The bar's keys come to it as they come to an answer (light-bar-land.ts): HOLDS says of what kinds it holds.
 */
import { useEffect, useRef } from 'react';
import { STAY_LIVE } from '@/utils/stay-live';
import { newsWords } from './news-later';
import { newsHeard, useCardNews } from './useNewsLater';

export const HOLDS = 'data-news-holds';

/** The key itself: a red dot where some of it is his to read or decide, and how many came. */
export function NewsFace({ words, dot, onShow, testId, holds }: { words: string; dot: boolean; onShow: () => void; testId: string; holds?: string }) {
  return (
    <span className="light-news-face"><button type="button" className="btn btn-link btn-sm btn-link-strong light-news-key" data-testid={testId} {...(holds ? { [HOLDS]: holds } : {})} title="Show it" {...STAY_LIVE} onClick={(e) => { e.stopPropagation(); onShow(); }}>{dot && <i className="task-unread-dot" aria-hidden="true" />}{words}</button></span>
  );
}

export function NewsKey({ thread, ids = null }: { thread: string; ids?: ReadonlySet<string> | null }) {
  const at = useRef<HTMLSpanElement>(null), { n, decide, his, behind, show } = useCardNews(thread, ids, at), words = newsWords(n, decide), dot = his > 0;
  useEffect(() => { for (const fn of [...newsHeard]) fn(); }, [words, dot]);
  return (
    <span ref={at} className="light-news" aria-live="polite" data-shown={n ? '' : undefined}>
      {n > 0 && <NewsFace words={words} dot={dot} onShow={show} testId="thread-light-news" holds={behind.his ? (behind.decide === behind.his ? 'decide' : behind.decide ? 'decide read' : 'read') : undefined} />}
    </span>
  );
}

/** What the key in the head of `card` says now, for the bar to say while that head is over the view (ThreadLightWhere.tsx); null: nothing. */
export function newsIn(card: Element): { words: string; dot: boolean; show: () => void } | null {
  const key = [...card.querySelectorAll<HTMLElement>('.light-news [data-testid="thread-light-news"]')].find((x) => x.closest('.org-thread, .thread-time-item') === card);
  return key ? { words: (key.textContent ?? '').trim(), dot: !!key.querySelector('.task-unread-dot'), show: () => key.click() } : null;
}
