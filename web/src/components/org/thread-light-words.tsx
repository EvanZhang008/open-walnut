/**
 * His own words on the lighter card (threads_light_card): on pale blue, as wide as they are, who said them and when in front of
 * them on the same line, and, past two lines, "... More". What is cut is measured before the first paint (one watch for all of
 * them) and only ever told to the page's CSS, so it draws nothing anew. A picture is never cut (2026-12-28: a strip of a few pixels
 * of it stood under his words): shut they are left out and counted beside the key, "1 picture", and open they stand whole.
 */
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { OrgThread, OrgThreadMessage } from '@/api/org-threads';
import { STAY_LIVE } from '@/utils/stay-live';
import { fullTime } from '@/utils/time';
import { Bubble } from './thread-bubble';
import { clock } from './thread-card-text';

/** When it was said. On a narrow card a day before today is the day alone (thread-light-card.css). `you`: said by him, in front of his words. */
export function LightTime({ at, now, you, waits, rest }: { at: string; now: number; you?: boolean; /** Nothing answered it yet. */ waits?: boolean; rest?: ReactNode }) {
  const words = clock(at, now), cut = /^(.*[^\s,])(,? \d{1,2}:\d{2}.*)$/.exec(words);
  const when = cut ? <>{cut[1]}<span className="org-request-clock">{cut[2]}</span></> : words;
  return you ? <span className="org-request-lead" title={fullTime(at)}>You {'\u00b7'} {when}{waits && <> {'\u00b7'} no reply yet</>}{rest} </span> : <span className="org-request-time">{when}</span>;
}

let cuts: ResizeObserver | null = null;
/** Tells each of his messages whether its words go on past what it shows: a line more, not a pixel of a taller letter. */
const watchCuts = (): ResizeObserver => (cuts ??= new ResizeObserver((all) => {
  const read = all.map(({ target: el }) => ({ el, cut: el.scrollHeight > el.clientHeight + 8 }));
  for (const { el, cut } of read) el.closest('.org-request-mine')?.toggleAttribute('data-cut', cut);
}));

export function LightSaid({ m, t, onShow, lead, children }: { m: OrgThreadMessage; t: OrgThread; onShow: ((m: OrgThreadMessage) => void) | null; lead: ReactNode; children?: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null), [whole, setWhole] = useState(false), [pictures, setPictures] = useState(0);
  // As drawn: those sent with it, those his words name by their place, and those on their way.
  useLayoutEffect(() => { setPictures(ref.current?.querySelectorAll('.org-thread-q img').length ?? 0); }, [m, children]);
  const says = pictures ? `${pictures} ${pictures > 1 ? 'pictures' : 'picture'}` : '';
  // Where his words are cut: right after them, whatever stands before the key.
  const dots = <span className="org-request-more-dots">{'\u2026'} </span>;
  useLayoutEffect(() => {
    const words = ref.current?.querySelector('.org-request-mine-words');
    if (!words || typeof ResizeObserver === 'undefined') return undefined;
    watchCuts().observe(words);
    return () => watchCuts().unobserve(words);
  }, []);
  return (
    <div ref={ref} className="org-request-mine" data-whole={whole ? '' : undefined} data-pictures={pictures || undefined}>
      <Bubble m={m} t={t} onShow={onShow} lead={lead}>{children}</Bubble>
      {!whole && (
        <span className="org-request-more">
          {says && <>{dots}<span className="org-request-pictures">{says}</span></>}
          <button type="button" className="btn btn-link btn-sm btn-link-strong" data-testid="org-request-more" aria-label="Show all of what you wrote" {...STAY_LIVE} onClick={() => setWhole(true)}>{!says && dots}More</button>
        </span>
      )}
    </div>
  );
}
