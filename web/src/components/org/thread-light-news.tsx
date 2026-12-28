/**
 * "1 new" in the head of a lighter card (threads_light_card): an answer came while he had the card in sight, and the card grows by his
 * press alone (news-later.ts, useNewsLater.ts). With nothing waiting it is the card's place on the page and draws nothing. It has a seat of its own over
 * the head's line, so it takes no room from it. The bar's keys come to it as they come to an answer (light-bar-land.ts): HOLDS says of what kinds it holds.
 */
import { useRef } from 'react';
import { STAY_LIVE } from '@/utils/stay-live';
import { newsWords } from './news-later';
import { useCardNews } from './useNewsLater';

export const HOLDS = 'data-news-holds';

export function NewsKey({ thread, ids = null }: { thread: string; ids?: ReadonlySet<string> | null }) {
  const at = useRef<HTMLSpanElement>(null), { n, decide, his, show } = useCardNews(thread, ids, at), words = newsWords(n, decide);
  return (
    <span ref={at} className="light-news" aria-live="polite" data-shown={n ? '' : undefined}>
      {n > 0 && <button type="button" className="btn btn-link btn-sm btn-link-strong light-news-key" data-testid="thread-light-news" {...(his ? { [HOLDS]: decide === his ? 'decide' : decide ? 'decide read' : 'read' } : {})} title="Show it" {...STAY_LIVE} onClick={(e) => { e.stopPropagation(); show(); }}>{his > 0 && <i className="task-unread-dot" aria-hidden="true" />}{words}</button>}
    </span>
  );
}
