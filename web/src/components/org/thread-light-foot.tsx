/**
 * The foot of the lighter card (threads_light_card): a field for a new Request (thread-light-reply.tsx), with no Request open a plain one for the thread, and, at the right, one Acknowledge
 * for every answer of the card. And the one line of every Request he is through with, at the card's top. A Request he handles while he
 * looks stays greyed where it stands, and is in that line the next time the card is drawn (drawn-open.ts).
 */
import { useContext, useEffect, useMemo, useRef, type ReactNode } from 'react';
import type { OrgThread, OrgThreadMessage, OrgThreadPatch } from '@/api/org-threads';
import { DisclosureButton } from '@/components/controls/Disclosure';
import { STAY_LIVE } from '@/utils/stay-live';
import { answersOf, boxGreyed, cardGreyed, undoOf, type AckStays } from './ack-stay';
import { doneOpen, useStandsDone } from './request-folds';
import { useKeptByPress } from './kept-by-press';
import { useCardKey } from './CardAckAll';
import { FootFieldContext, type FootField } from './card-field-slot';
import { holdsOf, leftIn, namesIn } from './request-pieces';
import { LongAnswersOf, notSeenWords, staysUnread, useUnopened } from './long-answer';
import { boxesAckAll } from './thread-card-ack';
import type { CardBox, CardBoxes } from './thread-card-boxes-model';
import { ReadTogether } from './thread-light-answer';
import { Seat } from './message-seat';
import { waitsUnread } from './news-later';
import { useAsksOn } from './thread-light-count';
import { useWaiting } from './useNewsLater';
import { footSeats, madeElsewhere, namesOut, stillOut, undoable, type FootPress } from './thread-light-presses';
import { AckUndoContext } from './useAckStay';

/** What a card gives its foot; its boxes draw it, for they know what he is through with. */
export interface LightFootParts { reply: ReactNode; ack: ReactNode }

export function LightFoot({ reply, ack, field }: LightFootParts & { field: FootField }) {
  return <FootFieldContext.Provider value={field}><div className="light-foot" data-testid="org-thread-light-foot">{reply}<span className="light-foot-end">{ack}</span></div></FootFieldContext.Provider>;
}

/** The one line of all he is through with on the card: an arrow and its word, no number, as every such line (`word`: request-pieces.ts lineWordIn). `says`: that and what he chose. `from`: the merged threads they came from, for a jump to one (thread-merged-show.ts). */
export function HandledKey({ word, holds, says, open, onTurn, from, within }: { word: string; /** How many stand behind it. */ holds: number; says: string; open: boolean; onTurn: () => void; from: string | undefined; /** Those Requests by name (request-folds.tsx RunLine). */ within?: readonly string[] | undefined }) {
  useStandsDone(open);
  return (
    <DisclosureButton expanded={open} inline className="light-handled-key" data-testid="org-thread-handled" data-within={open ? undefined : within?.join('\n')} data-holds={holds} data-merged-from={open ? undefined : from} title={says === word ? undefined : says} {...STAY_LIVE} {...doneOpen(open)} onClick={onTurn}>
      {word}
    </DisclosureButton>
  );
}

/** His presses on several of the answers in `boxes` that no foot here knows of (thread-light-presses.ts madeElsewhere). */
export function pressesOn(m: AckStays, t: OrgThread, boxes: readonly CardBox<OrgThreadMessage>[], known: readonly FootPress[] = []): FootPress[] {
  const taken = (m.stays.get(t.id)?.taken ?? []).map((p) => answersOf(p.boxes)).filter((names) => names.length > 1);
  return taken.length ? madeElsewhere(taken, known, boxes.flatMap((b) => namesIn(t, b))) : [];
}

/**
 * "Acknowledge all 3": every answer of the card he has not acted on, in one write, each greyed where it stands; then its Undo, in the
 * same seat; where he opened long answers since and there is more to acknowledge, that Undo stands beside it (thread-light-presses.ts). A decision is none of them. With one answer left that one has its own key, so none here; where it stood while he looks its room stays.
 * "Acknowledge 2": beside answers he has not opened or not had on his screen (long-answer.ts), which it neither counts nor reads. `onAck`: `each`, a press on the answers and not on the card.
 */
export function LightAckAll({ t, boxes: card, unread, onAck }: { /** How many of these answers he has not acted on, where they are not the whole card's. */ unread?: number; t: OrgThread; boxes: Pick<CardBoxes<OrgThreadMessage>, 'decision' | 'open' | 'earlier'>; onAck: (patch: OrgThreadPatch, each: boolean) => void }) {
  const { m, boxes, greyed } = useCardKey(t, card, true), undo = useContext(AckUndoContext), together = useContext(ReadTogether);
  const unopened = useUnopened(), notSeen = useContext(LongAnswersOf)?.unseen, whole0 = useAsksOn(t).read, all0 = unread ?? whole0;
  const kept = unopened.size ? [...(boxes.decision ? [boxes.decision] : []), ...boxes.open].reduce((sum, b) => sum + leftIn(t, b, greyed, unopened), 0) : 0, n = Math.max(0, all0 - kept);
  // Of these, the ones he has not had on his screen: said as such.
  const under = kept && notSeen?.size ? [...(boxes.decision ? [boxes.decision] : []), ...boxes.open].reduce((sum, b) => sum + leftIn(t, b, greyed, new Set(notSeen.keys())), 0) : 0, long = kept - under;
  // Those that wait behind "1 new" (news-later.ts): no box of the card holds them, so it neither counts nor reads them, and says so.
  const late = useWaiting(t.id, useMemo(() => (unread === undefined ? null : new Set([...(boxes.decision ? [boxes.decision] : []), ...boxes.open, ...boxes.earlier].flatMap((b) => b.messages.map((x) => x.id)))), [unread, boxes])).his;
  const at0 = unread === undefined ? 'foot' : `foot ${boxes.open[0]?.key ?? boxes.decision?.key ?? ''}`;
  const most = useKeptByPress(t.id, `${at0} most`, 0), presses = useKeptByPress<readonly FootPress[]>(t.id, `${at0} presses`, []), twice = useRef(false);
  if (all0 > 1) most.current = Math.max(most.current, all0);
  const elsewhere = pressesOn(m, t, [...(card.decision ? [card.decision] : []), ...card.open, ...card.earlier], presses.current);
  if (elsewhere.length) { presses.current = [...elsewhere, ...presses.current]; most.current = Math.max(most.current, ...elsewhere.map((p) => p.n)); }
  const whole = cardGreyed(m, t.id), pending = !!m.stays.get(t.id)?.pending;
  // The press as the server filed it, and a name its Undo is asked by. A name may be in a later press too: then that is not this one.
  const filed = (p: FootPress) => { for (const by of p.names) { const press = undoOf(m, t.id, by, true); if (press && p.names.every((x) => press.boxes.includes(x))) return { press, by }; } return undefined; };
  presses.current = stillOut(presses.current, (name) => whole || boxGreyed(m, t.id, name), (p) => !!filed(p));
  const { asks, seat, beside } = footSeats({ left: n, kept, out: presses.current, canUndo: (p) => !!undo && undoable(p, !!filed(p), pending) });
  // Its place is kept once it was drawn, so nothing beside it moves.
  if (beside) twice.current = true;
  // Taken back from anywhere else (the keyboard), each answer has its own key again.
  useEffect(() => { if (together) together.current = namesOut(presses.current); });
  if (!most.current) return null;
  const all = asks ? boxesAckAll(t, boxes, { min: 1, left: (b) => holdsOf(t, b, greyed, unopened).left }) : null;
  const word = (k: number) => (kept || late ? `Acknowledge ${k}` : `Acknowledge all ${k}`);
  const ask = all ? () => {
    const names = all.patch.ack_answers?.map((a) => a.id) ?? [];
    // Beside an earlier press it goes by the answers, not the card: the card's own grey would leave this one no Undo once that one is taken back.
    const each = kept > 0 || late > 0 || presses.current.length > 0;
    if (names.length) presses.current = [...presses.current, { n, names }];
    if (together) together.current = namesOut(presses.current);
    onAck(all.patch, each);
  } : undefined;
  const back = (p: FootPress | undefined) => {
    const made = p && filed(p);
    return made ? () => {
      if (together) together.current = namesOut(presses.current.filter((x) => x !== p));
      // The card's last press is the card's own to take back; an older one goes by its name.
      undo!(t.id, whole && undoOf(m, t.id) === made.press ? undefined : made.by);
    } : undefined;
  };
  return (
    <span className="light-foot-ack">
      {(beside || twice.current) && <Seat ask={undefined} undo={back(beside)} waiting={!!beside && !filed(beside)} keep words={{ press: '', undo: `Undo ${beside?.n}`, room: `Undo ${most.current}` }} />}
      <Seat ask={ask} undo={back(seat)} waiting={!!seat && !filed(seat)} keep testId="org-thread-ack-all" title={[long && staysUnread(long), under && notSeenWords(under), late && waitsUnread(late)].filter(Boolean).join('; ') || undefined} words={{ press: word(n), undo: `Undo ${seat?.n}`, room: `Acknowledge all ${most.current}` }} />
    </span>
  );
}
