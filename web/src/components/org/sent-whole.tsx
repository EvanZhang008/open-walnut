/**
 * Words he just sent, longer than the field he wrote them in (2026-12-26, a check of the page: nine lines went from a Reply, six
 * stood there, the sixth cut in half, and nothing said there were more or opened them). They stand in exactly the room the
 * field had, so nothing on the page moves at his Send; where that hides some of them they fade at that edge and "Show all" stands
 * by them. His press gives the place the height they need, and what is under it goes down by that much: he asked for it. One rule for
 * every place his words stand in after a send: a message of a Request (RequestCard.tsx), the place of any other Reply
 * (thread-box-reply.tsx) and his own answer to a decision (stay-said.tsx). Drawn anew, a message is as tall as its words anyway.
 */
import { useReducer, useRef, type ReactNode, type RefObject } from 'react';
import { DisclosureButton } from '@/components/controls/Disclosure';
import { useCutOff } from '@/hooks/useCutOff';
import { STAY_LIVE } from '@/utils/stay-live';

/** The place of a send: how much taller than its field he made it. Kept on the send, so it stays so wherever that is drawn. */
export interface Room { more?: number }

export interface SentWhole {
  ref: RefObject<HTMLDivElement | null>;
  /** On the place while it hides some of his words (the fade: thread-requests.css). */
  attrs: { 'data-cut'?: '' };
  /** "Show all", while there is more. */
  key: ReactNode;
}

/** Of the place `ref` is on: `parts`, what in it cuts the words (none: the place itself); `room`, where his press is kept; `opened`, told of it where the height is given by another. */
export function useSentWhole(room: Room | null | undefined, parts?: string, opened?: () => void): SentWhole {
  const ref = useRef<HTMLDivElement>(null), [, drawn] = useReducer((n: number) => n + 1, 0);
  const cut = useCutOff(ref, { whole: !room, ...(parts ? { parts } : {}) }) && !!room;
  const open = () => {
    const el = parts ? ref.current?.querySelector(parts) : ref.current;
    if (!el || !room) return;
    room.more = (room.more ?? 0) + el.scrollHeight - el.clientHeight;
    drawn();
    opened?.();
  };
  return {
    ref, attrs: cut ? { 'data-cut': '' } : {},
    // The field may have his caret yet, unseen, for his next words: a press here leaves it there.
    key: cut ? <DisclosureButton inline expanded={false} className="org-sent-whole" data-testid="org-sent-whole" {...STAY_LIVE} onMouseDown={(e) => e.preventDefault()} onClick={open}>Show all</DisclosureButton> : null,
  };
}
