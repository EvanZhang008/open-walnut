/**
 * The foot of the lighter card (threads_light_card; 2026-12-27, the page the user picked): one row for what no answer's own row can
 * do. "Reply to thread..." (thread-light-reply.tsx), then one line for every Request he is through with, which opens downwards, under
 * the row, with Expand all only while it is open; at the right one Acknowledge for every answer of the card. A Request he handles
 * while he looks stays greyed where it stands, and is counted in that line the next time the card is drawn (drawn-open.ts).
 */
import { useContext, useEffect, useLayoutEffect, useMemo, useRef, type ReactNode } from 'react';
import type { OrgThread, OrgThreadMessage, OrgThreadPatch } from '@/api/org-threads';
import { DisclosureButton } from '@/components/controls/Disclosure';
import { STAY_LIVE } from '@/utils/stay-live';
import { boxGreyed, cardGreyed, undoOf } from './ack-stay';
import { COLLAPSE, doneOpen, useStandsDone } from './request-folds';
import { useKeptByPress } from './kept-by-press';
import { useCardKey } from './CardAckAll';
import { holdsOf, leftIn } from './RequestCard';
import { LongAnswersOf, notSeenWords, staysUnread, useUnopened } from './long-answer';
import { boxesAckAll } from './thread-card-ack';
import type { CardBoxes } from './thread-card-boxes-model';
import { ReadTogether } from './thread-light-answer';
import { Seat } from './message-seat';
import { waitsUnread } from './news-later';
import { useAsksOn } from './thread-light-count';
import { useWaiting } from './useNewsLater';
import { footSeats, namesOut, stillOut, undoable, type FootPress } from './thread-light-presses';
import { AckUndoContext } from './useAckStay';

/** What a card gives its foot; its boxes draw it, for they know what he is through with. */
export interface LightFootParts { reply: ReactNode; ack: ReactNode }

export function LightFoot({ reply, ack, handled, all }: LightFootParts & { /** The line of what is handled; none: nothing is. */ handled: ReactNode; /** Expand all. */ all: ReactNode }) {
  return <div className="light-foot" data-testid="org-thread-light-foot">{reply}{handled}<span className="light-foot-end">{all}{ack}</span></div>;
}

/** "9 handled Requests", on a card's foot and By conversation: `only` Requests among them, else "9 handled". */
export const handledWords = (n: number, only: boolean): readonly [string, string] => [`${n} handled`, only ? ` ${n > 1 ? 'Requests' : 'Request'}` : ''];

/** `n` Requests he is through with, `only` Requests among them (no update of the agent's own). `from`: the merged threads they came from, for a jump to one (thread-merged-show.ts). */
export function HandledKey({ n, only, says, open, onTurn, from, within }: { /** The Requests behind it (request-folds.tsx RunLine). */ within?: readonly string[] | undefined; n: number; only: boolean; says: string; open: boolean; onTurn: () => void; from: string | undefined }) {
  const [count, what] = handledWords(n, only);
  useStandsDone(open);
  return (
    <DisclosureButton expanded={open} inline className="light-handled-key" data-testid="org-thread-handled" data-within={open ? undefined : within?.join('\n')} data-merged-from={open ? undefined : from} title={says} aria-label={`${count}${what}: ${says}`} {...STAY_LIVE} {...doneOpen(open)} onClick={onTurn}>
      {count}{what && <span className="light-handled-what">{what}</span>}{open && COLLAPSE}
    </DisclosureButton>
  );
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
  const whole = cardGreyed(m, t.id), pending = !!m.stays.get(t.id)?.pending;
  // The press as the server filed it, and a name its Undo is asked by. A name may be in a later press too: then that is not this one.
  const filed = (p: FootPress) => { for (const by of p.names) { const press = undoOf(m, t.id, by, true); if (press && p.names.every((x) => press.boxes.includes(x))) return { press, by }; } return undefined; };
  presses.current = stillOut(presses.current, (name) => whole || boxGreyed(m, t.id, name), (p) => !!filed(p));
  const { asks, seat, beside } = footSeats({ left: n, kept, out: presses.current, canUndo: (p) => !!undo && undoable(p, !!filed(p), pending) });
  // Its place is kept once it was drawn, so nothing beside it moves.
  if (beside) twice.current = true;
  // Taken back from anywhere else (the keyboard), each answer has its own key again.
  useEffect(() => { if (together) together.current = namesOut(presses.current); });
  // On a narrow card the row then has no room for the line of what is handled (thread-light-foot.css).
  const at = useRef<HTMLSpanElement>(null), two = twice.current;
  useLayoutEffect(() => { if (two) at.current?.closest('.light-foot')?.toggleAttribute('data-two-keys', true); }, [two]);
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
    <span className="light-foot-ack" ref={at}>
      {(beside || twice.current) && <Seat size="btn-foot" ask={undefined} undo={back(beside)} waiting={!!beside && !filed(beside)} keep words={{ press: '', undo: `Undo ${beside?.n}`, room: `Undo ${most.current}` }} />}
      <Seat size="btn-foot" ask={ask} undo={back(seat)} waiting={!!seat && !filed(seat)} keep testId="org-thread-ack-all" title={[long && staysUnread(long), under && notSeenWords(under), late && waitsUnread(late)].filter(Boolean).join('; ') || undefined} words={{ press: word(n), undo: `Undo ${seat?.n}`, room: `Acknowledge all ${most.current}` }} />
    </span>
  );
}
