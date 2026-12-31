/**
 * His own words on the lighter card (threads_light_card): on pale blue, as wide as they are, who said them and when in front of
 * them on the same line, and, past two lines, "... More". What is cut is measured before the first paint (one watch for all of
 * them) and only ever told to the page's CSS, so it draws nothing anew. A picture is never cut (2026-12-28: a strip of a few pixels
 * of it stood under his words): shut they are left out and counted beside the key, "1 picture", and open they stand whole.
 *
 * A press anywhere on words that go on opens them, and a second one shuts them. The way to the chat is "Show in chat" in the menu
 * of the answer under them; words nothing answered yet have no such menu, so theirs stands at their end once they are open.
 */
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { OrgThread, OrgThreadMessage } from '@/api/org-threads';
import { holdInBox, scrollerOf } from '@/hooks/scroll-jump';
import { STAY_LIVE } from '@/utils/stay-live';
import { fullTime } from '@/utils/time';
import { MessageReactions } from '@/components/sessions/message-reactions';
import { Bubble } from './thread-bubble';
import { asSaid, filedAs, type SentInPlace } from './sent-in-place';
import { clock } from './thread-card-text';
import { waitsOn } from './waits-on';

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

/** LightTime in front of words he sent from a field of thread `t`, where they stand in its place: whether they wait is asked of the message they are filed as, once there is one (waits-on.ts). */
export function SentTime({ s, t, now }: { s: SentInPlace; t: OrgThread; now: number }) {
  const m = t.messages.find((x) => filedAs(s, x));
  return <><LightTime at={s.at} now={now} you waits={waitsOn(t)(m ?? asSaid(s))} /><MessageReactions list={m?.reactions} /></>;
}

export function LightSaid({ m, t, onShow, waits, sent, lead, children }: { /** Nothing answered it yet. */ waits?: boolean; /** He just sent it: its place has a key of its own for the rest (sent-whole.tsx). */ sent?: boolean; m: OrgThreadMessage; t: OrgThread; onShow: ((m: OrgThreadMessage) => void) | null; lead: ReactNode; children?: ReactNode }) {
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
  const toChat = !!waits && !!onShow;
  // Words that are all in sight have nothing to open: a press on them changes nothing.
  const turn = () => {
    if (!whole && !toChat && !pictures && !ref.current?.hasAttribute('data-cut')) return;
    // What he pressed stays: the list holds these words, not the row at the middle of the view, which they push down.
    const at = ref.current, box = at && scrollerOf(at);
    if (at && box) holdInBox(box, { el: at });
    setWhole(!whole);
  };
  return (
    <div ref={ref} className="org-request-mine" data-whole={whole ? '' : undefined} data-pictures={pictures || undefined} data-to-chat={toChat ? '' : undefined}>
      <Bubble m={m} t={t} onShow={null} {...(sent ? {} : { onTurn: turn })} lead={lead}>
        {children}
        {whole && toChat && <button type="button" className="btn btn-link btn-sm btn-link-strong org-request-to-chat" data-testid="org-request-to-chat" title="Show this message in the chat" {...STAY_LIVE} onClick={() => onShow(m)}>Show in chat</button>}
      </Bubble>
      {/* Open, it is the keyboard's way back alone: a press on the words is the pointer's. */}
      <span className="org-request-more">
        {!whole && says && <>{dots}<span className="org-request-pictures">{says}</span></>}
        <button type="button" className="btn btn-link btn-sm btn-link-strong org-request-more-key" data-testid="org-request-more" aria-expanded={whole} aria-label={whole ? 'Show less of what you wrote' : 'Show all of what you wrote'} {...STAY_LIVE} onClick={turn}>{whole ? 'Less' : <>{!says && dots}More</>}</button>
      </span>
    </div>
  );
}
