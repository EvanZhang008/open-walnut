/**
 * Acknowledge on a decision that waits on him: it closes the question and picks nothing (src/core/org/decision-ack.ts). The one
 * key for every kind of decision: the parts that answer one (its choices, a letter's, a Board choice's, the ask of a task) say
 * what it sends, and the decision's box draws it at the end of its last row, where every message has its Acknowledge. An ask
 * drawn with no such box (a task's row, the inbox) has it under its own field. It never stands for a press on an option, and
 * "Acknowledge all" never presses it.
 */
import { createContext, useContext, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useExperimental } from '@/hooks/useExperimental';
import { undoAck, useAckWaits } from './ack-grace';
import { AskedNoMore } from './card-field-slot';
import { MESSAGE_KEYS } from './message-keys';
import { useLightCard } from './light-card';
import { Seat } from './message-seat';
import { ACK_WORD, UNDO_WORD } from './stay-words';

const TITLE = 'Close this question without choosing';

/** What the row of a decision draws of its Acknowledge: the press, the Undo of one that waits, and whether he acknowledged it. */
export interface AckSeat { press?: () => void; undo?: () => void; acked?: true }

/** The row around a decision's answer takes its Acknowledge: null when it has none. */
export const DecisionAckPlace = createContext<((seat: AckSeat | null) => void) | null>(null);

/** For a row that draws it: what stands there now, and what takes it. */
export const useAckSeat = (): readonly [AckSeat | null, (seat: AckSeat | null) => void] => useState<AckSeat | null>(null);

/** In the row of a decision: the key every message of that card has its Acknowledge in, Undo in its place while the press waits. One key all the while, so his focus stays on it. */
export function DecisionSeat({ seat: { press, undo } }: { seat: AckSeat }): ReactNode {
  const light = useLightCard();
  let testId = 'org-thread-decision-ack';
  if (!press && !undo) return null;
  if (light) return <Seat ask={press} undo={undo} waiting={false} keep={false} testId={testId} title={TITLE} />;
  if (!press) testId = 'thread-ack-stay-undo';
  return <button type="button" className={MESSAGE_KEYS.ack} data-testid={testId} title={press && TITLE} onClick={press ?? undo}>{press ? 'Acknowledge' : UNDO_WORD}</button>;
}

/**
 * `onAck` null: he answered it already, or it can be answered nowhere. `waits`: the name his press waits under (ack-grace.ts),
 * where the place it stands in has no greyed card to say it. `acked`: he closed it here, so it says so.
 */
export function DecisionAckKey({ onAck, waits = '', acked = false }: { onAck: (() => void) | null; waits?: string; acked?: boolean }): ReactNode {
  const on = useExperimental('threads_request_response'), place = useContext(DecisionAckPlace), noMore = useContext(AskedNoMore);
  const latest = useRef(onAck), can = on && !!onAck, undo = useAckWaits(waits), said = acked || undo;
  latest.current = onAck;
  useLayoutEffect(() => {
    if (!place || !(can || said)) return;
    place(said ? { acked: true, ...(undo ? { undo: () => undoAck(waits) } : {}) } : { press: () => latest.current?.() });
    return () => place(null);
  }, [place, can, said, undo, waits]);
  if (place) return null;
  if (said) return <div className="org-answer-ack"><AckedWord id={waits} /></div>;
  return can ? <div className="org-answer-ack" inert={noMore}><DecisionSeat seat={{ press: onAck! }} /></div> : null;
}

/** What an ask with no greyed card says of his press: Acknowledged, and Undo while it can be taken back. */
export function AckedWord({ id }: { id: string }) {
  const undo = useAckWaits(id);
  return <span className="org-answer-acked" role="status">{ACK_WORD}{undo && <button type="button" className="btn btn-link btn-link-inline" data-testid="org-decision-ack-undo" onClick={() => undoAck(id)}>{UNDO_WORD}</button>}</span>;
}
