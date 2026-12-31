/**
 * A part of a card opened by hand that can hold finished content: the boxes behind Load earlier, the whole Conversation, a
 * Watching row opened into its card. It shuts when the reader leaves the page, hiding the window included, by the one fold of all
 * finished content (fold-as-he-leaves.ts), so it does not stand open on return. One that holds something not yet read or decided,
 * a sent message with no answer yet, or unsent words stays as it was.
 */
import { useEffect, useRef, useState, type RefObject } from 'react';
import type { OrgThread } from '@/api/org-threads';
import { status5Of, type Status5Thread } from '../../../../src/core/org/thread-status5';
import { CARDS, holdsWords, onLeaving } from './fold-as-he-leaves';
import { busy } from './request-folds';
import { earlierNew } from './thread-card-boxes-model';

/** Whether the reader is through with all of `t`, or with what its messages `of` say alone: by the one status of each message, whatever look the card has. Pure. */
export function throughWith(t: OrgThread, now: number, of?: readonly string[]): boolean {
  const { messages, boxes, unanswered, unrecorded } = status5Of(t as unknown as Status5Thread, now);
  const mine = of && new Set(of), done = (all: Record<string, string> = {}) => Object.entries(all).every(([id, s]) => (mine && !mine.has(id)) || s === 'acknowledged');
  return done(messages) && done(boxes) && done(unrecorded) && !unanswered?.some((id) => !mine || mine.has(id));
}

/** The same of the boxes behind Load earlier, by the boxes: a message can have one answer there and another, not read, in view. Pure. */
export function throughWithEarlier(t: OrgThread, boxes: Parameters<typeof earlierNew>[0], now: number): boolean {
  const his = new Set(boxes.earlier.flatMap((b) => b.messages.map((m) => m.id)));
  return !earlierNew(boxes) && !status5Of(t as unknown as Status5Thread, now).unanswered?.some((id) => his.has(id));
}

/** Whether such a part is open, shut from the start. `ground`: anything drawn in its card. `done`: whether the reader is through with what it holds, asked on leaving the page. */
export function useOpenTillHeLeaves(ground: RefObject<HTMLElement | null>, done: () => boolean): [boolean, (open: boolean) => void] {
  const [open, setOpen] = useState(false), asks = useRef(done);
  asks.current = done;
  useEffect(() => {
    const card = open ? ground.current?.closest<HTMLElement>(CARDS) : null;
    return card ? onLeaving(card, { ends: () => asks.current() && !busy(card) && !holdsWords(card), fold: () => setOpen(false) }) : undefined;
  }, [open, ground]);
  return [open, setOpen];
}
