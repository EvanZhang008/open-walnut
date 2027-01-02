/** The one seat at the end of a message's row, on every card that draws one: Acknowledge, and Undo in its place once he pressed it. */
import { useEffect, useRef } from 'react';
import { STAY_LIVE } from '@/utils/stay-live';
import { MESSAGE_KEYS } from './message-keys';

const ONE = { press: 'Acknowledge', undo: 'Undo', room: 'Acknowledge' };

/**
 * The seat at the row's end: Acknowledge, then Undo, one key all the while, so the focus stays on it and nothing beside it moves.
 * `waiting`: his press is on its way and has no Undo yet; one he makes now goes as soon as it has. With neither, `keep` holds the
 * room, so Reply is in the same place on every answer. The widest word it says keeps the seat's width (`.btn-reserve`).
 */
export function Seat({ ask, undo, waiting, keep, words = ONE, testId = 'org-response-ack', title }: { /** What its press leaves alone. */ title?: string | undefined; ask: (() => void) | undefined; undo: (() => void) | undefined; waiting: boolean; keep: boolean; /** What it says before his press and after it, and the widest it said while he looks. */ words?: { press: string; undo: string; room: string }; testId?: string }) {
  const wants = useRef(false);
  useEffect(() => { if (wants.current && undo) { wants.current = false; undo(); } if (!waiting && !undo) wants.current = false; }, [undo, waiting]);
  if (!ask && !undo && !waiting) return keep ? <span className="btn btn-sm btn-message org-request-seat" aria-hidden="true"><span className="btn-reserve" data-r1={words.room} /></span> : null;
  return ask
    ? <button key="seat" type="button" className={`${MESSAGE_KEYS.ack} btn-message org-request-seat`} data-testid={testId} title={title} onClick={ask}><span className="btn-reserve" data-r1={words.room}><span className="org-request-seat-word">{words.press}</span></span></button>
    : <button key="seat" type="button" className="btn btn-sm btn-ghost btn-message thread-ack-stay-key org-request-seat" data-testid="thread-ack-stay-undo" {...STAY_LIVE} onClick={() => { if (undo) undo(); else wants.current = true; }}><span className="btn-reserve" data-r1={words.room}><span className="org-request-seat-word">{words.undo}</span></span></button>;
}
