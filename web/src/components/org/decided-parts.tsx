/** A decision he made, as every card draws it: the question, and what it offered with his pick marked. */
import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { wasTakenBack } from '@/api/kept-writes';
import { keepAt, placeInList, type Place } from '@/hooks/scroll-jump';
import type { Chose } from '../../../../src/core/org/thread-repick';
import { AskOptions } from './ask-options';
import { useCardIds } from './card-ids';
import { useLightCard } from './light-card';
import { LIGHT_CHOICES, LightOptionsPlace } from './light-options';
import { PickUndo } from './pick-undo';
import type { BoxReplyTo } from './thread-box-reply';

/** Sends another option of a decision he made, by the card's own way for his words (BoxReplyTo `pick`). None: this card sends nothing. */
export const ChangePickContext = createContext<BoxReplyTo['pick'] | null>(null);

const NO_PICK = async () => false;

/**
 * What it offered, drawn as the options it had while it waited (AskOptions, actions/ask-card.css): each with its detail, the
 * recommended one and the one he picked marked. While the agent has written nothing since (`chose.change`,
 * core/org/thread-repick.ts) another one is a key, and is his pick from that press on; after that they are greyed, and he writes instead.
 */
export function DecidedOptions({ of, chose: { options, pick, change, askId } }: { /** The question, by the name of its stored message (questionNameOf). */ of?: string | undefined; chose: Chose }) {
  const send = useContext(ChangePickContext), light = useLightCard();
  const recommended = options.find((c) => c.recommended)?.label;
  // Marked from his press; the thread says it itself once the server filed it. His last press counts (last-pick.ts), so it alone says how it went.
  const [next, setNext] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const out = useRef<string | null>(null), presses = useRef(0), filed = useRef(pick);
  filed.current = pick;
  useEffect(() => { if (out.current === null) setNext(null); }, [pick]);
  // The options stay under his pointer: the head over them says the new answer, and a longer one can take a line more (390 px).
  const rows = useRef<HTMLDivElement>(null);
  const at = useRef<{ place: Place; scrolled: number | undefined } | null>(null);
  const placed = () => { const place = rows.current && placeInList(rows.current); at.current = place && { place, scrolled: place.list?.scrollTop }; };
  useLayoutEffect(() => {
    const was = at.current;
    at.current = null;
    if (was && rows.current && was.place.list?.scrollTop === was.scrolled) keepAt(rows.current, was.place);
    if (was && out.current !== null) placed();
  }, [pick]);
  const press = async (label: string) => {
    if (!send || !change) return;
    const mine = (presses.current += 1);
    out.current = label;
    setFailed(null);
    setNext(label);
    placed();
    const ok = await send(change, label, next ?? pick).catch(() => false);
    if (mine !== presses.current) return;
    out.current = null;
    if (!ok) { at.current = null; if (!change.goesOut || !wasTakenBack(change.goesOut)) setFailed(label); }
    if (!ok || filed.current === label) setNext(null);
  };
  return (
    <div ref={rows} className={`org-decided-options${light ? ` ${LIGHT_CHOICES}` : ''}`}>
      <LightOptionsPlace><AskOptions testId="org-thread-decided-options" {...(of ? { question: of } : {})} options={options.map(({ label, detail }) => ({ value: label, label, ...(detail ? { title: detail } : {}) }))} {...(recommended ? { recommended } : {})} chosen={next ?? pick ?? ''} disabled onPick={NO_PICK} {...(change?.goesOut ? { changeOut: change.goesOut } : {})} {...(send && change ? { onChange: (label: string) => void press(label), failed } : {})} /></LightOptionsPlace>
      <PickUndo askId={send && change && out.current === null ? askId : undefined} />
    </div>
  );
}

export function DecidedQuestion({ text }: { text: string }) {
  const said = useCardIds()(text).trim();
  return said ? <p className="org-thread-decided-question" data-testid="org-thread-decided-question">{said}</p> : null;
}

/** Why the agent took the question over it back, in its own words. */
export function TakenBack({ text }: { text: string }) {
  const said = useCardIds()(text).trim();
  return said ? <p className="org-thread-taken-back" data-testid="org-thread-taken-back">{said}</p> : null;
}
