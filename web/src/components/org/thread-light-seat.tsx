/**
 * The seat at the end of the one row under a message on the lighter card (threads_light_card): Acknowledge, then Undo, one key
 * all the while, so the focus stays on it and nothing beside it moves. `waiting`: his press is on its way and has no Undo yet;
 * one he makes now goes as soon as it has. With neither, `keep` holds the room, so Reply is in the same place under every
 * message. The widest word it says keeps the seat's width (`.btn-reserve`).
 */
import { useEffect, useRef } from 'react';
import { STAY_LIVE } from '@/utils/stay-live';
import { MESSAGE_KEYS } from './message-keys';

export function LightSeat({ ask, undo, waiting, keep, testId, mark }: { ask: (() => void) | undefined; undo: (() => void) | undefined; waiting: boolean; keep: boolean; /** The Acknowledge's own. */ testId: string; /** It marks the card seen and reads no reply (chat-thread-card-grey.ts SEEN_BY). */ mark?: boolean }) {
  const wants = useRef(false);
  useEffect(() => { if (wants.current && undo) { wants.current = false; undo(); } if (!waiting && !undo) wants.current = false; }, [undo, waiting]);
  if (!ask && !undo && !waiting) return keep ? <span className="btn btn-sm btn-message org-request-seat" aria-hidden="true"><span className="btn-reserve" data-r1="Acknowledge" /></span> : null;
  return ask
    ? <button key="seat" type="button" className={`${MESSAGE_KEYS.ack} btn-message org-request-seat`} data-testid={testId} {...(mark ? { 'data-seen-mark': '' } : {})} onClick={ask}><span className="btn-reserve"><span className="org-request-seat-word">Acknowledge</span></span></button>
    : <button key="seat" type="button" className="btn btn-sm btn-ghost btn-message thread-ack-stay-key org-request-seat" data-testid="thread-ack-stay-undo" {...STAY_LIVE} onClick={() => { if (undo) undo(); else wants.current = true; }}><span className="btn-reserve" data-r1="Acknowledge"><span className="org-request-seat-word">Undo</span></span></button>;
}
