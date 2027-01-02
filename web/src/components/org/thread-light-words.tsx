/**
 * His own words on the lighter card (threads_light_card): a grey bubble at the right with their time in it, as on every card. Over an
 * answer he has not read they are one line, cut by the page's CSS and measured by nothing; a press opens them whole, and they stay so.
 */
import { useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import type { OrgThread, OrgThreadMessage } from '@/api/org-threads';
import { holdInBox, scrollerOf } from '@/hooks/scroll-jump';
import { fullTime } from '@/utils/time';
import { reactionsOf } from '@/components/sessions/message-reactions';
import { Bubble } from './thread-bubble';
import { underWords } from './thread-said-bubble';
import { filedAs, type SentInPlace } from './sent-in-place';
import { picturesWord } from './stay-words-sent';
import { clock } from './thread-card-text';

/** A day before today begins with a capital where it stands alone under a message. */
export const sentAt = (at: string, now: number): string => { const said = clock(at, now); return said.charAt(0).toUpperCase() + said.slice(1); };

/** When it was said. On a narrow card a day before today is the day alone (thread-light-card.css). `you`: said by him, in front of his words. */
export function LightTime({ at, now, you }: { at: string; now: number; you?: boolean }) {
  const words = sentAt(at, now), cut = /^(.*[^\s,])(,? \d{1,2}:\d{2}.*)$/.exec(words);
  const when = cut ? <>{cut[1]}<span className="org-request-clock">{cut[2]}</span></> : words;
  return you ? <span className="org-request-lead" title={fullTime(at)}>You {'\u00b7'} {when} </span> : <span className="org-request-time">{when}</span>;
}

/** LightTime in front of words he sent from a field of thread `t`, where they stand in its place. */
export function SentTime({ s, t, now }: { s: SentInPlace; t: OrgThread; now: number }) {
  const m = t.messages.find((x) => filedAs(s, x));
  return <><LightTime at={s.at} now={now} you />{reactionsOf(m)}</>;
}

export function LightSaid({ m, t, now, onShow, short, past, rest, children }: { /** He opened the line they are in: grey, as what is handled. */ past?: boolean; m: OrgThreadMessage; t: OrgThread; now: number; /** Words nothing answered yet: their chat is where he follows them. */ onShow: ((m: OrgThreadMessage) => void) | null; /** An answer he has not read stands under it. */ short: boolean; /** What opens the rest of words he just sent, beside their time (sent-whole.tsx). */ rest?: ReactNode; children?: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null), [whole, setWhole] = useState(false), was = useRef(short);
  // Once one line it stays one while the card is drawn: his press on the answer under it makes no line more over it.
  if (short) was.current = true;
  // One line of his words has no room for his pictures: it says how many there are.
  const cut = was.current && !whole, pictures = m.images?.length ?? 0;
  const open = (e?: KeyboardEvent) => {
    e?.preventDefault();
    // What he pressed stays: the list holds these words, not the row at the middle of the view, which they push down.
    const at = ref.current, box = at && scrollerOf(at);
    if (at && box) holdInBox(box, { el: at });
    setWhole(true);
  };
  return (
    <div ref={ref} className={`org-request-mine${cut ? ' is-short' : ''}${past ? ' is-past' : ''}`} {...(cut ? { role: 'button', tabIndex: 0, title: 'Show all of it', onKeyDown: (e: KeyboardEvent) => { if (e.key === 'Enter' || e.key === ' ') open(e); } } : {})}>
      <Bubble m={m} t={t} onShow={cut ? null : onShow} {...(cut ? { onTurn: () => open() } : {})}>
        {children}
        {underWords(m, <>{cut && pictures > 0 && <>{picturesWord(pictures)} {'\u00b7'} </>}{sentAt(m.at, now)}{rest}</>)}
      </Bubble>
    </div>
  );
}
