/**
 * A part of a card he opened by hand that can hold what he is done with: the boxes behind Load earlier, the whole Conversation, a
 * Watching row opened into its card. It shuts as he leaves the page, by the one fold of all he is done with (fold-as-he-leaves.ts;
 * 2026-12-29: he hid the window and came back, and each stood open). One that holds something he has not read or decided, a message
 * of his with no answer yet, or words he did not send stays as he left it.
 */
import { useEffect, useRef, useState, type RefObject } from 'react';
import type { OrgThread } from '@/api/org-threads';
import { status5Of, type Status5Thread } from '../../../../src/core/org/thread-status5';
import { CARDS, holdsWords, onLeaving } from './fold-as-he-leaves';
import { busy } from './request-folds';
import { earlierNew } from './thread-card-boxes-model';

/** He is through with all of `t`, or with what its messages `of` say alone: by the one status of each message, whatever look the card has. Pure. */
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

/** Whether such a part is open, shut from the start. `ground`: anything drawn in its card. `done`: he is through with what it holds, asked as he leaves. */
export function useOpenTillHeLeaves(ground: RefObject<HTMLElement | null>, done: () => boolean): [boolean, (open: boolean) => void] {
  const [open, setOpen] = useState(false), asks = useRef(done);
  asks.current = done;
  useEffect(() => {
    const card = open ? ground.current?.closest<HTMLElement>(CARDS) : null;
    return card ? onLeaving(card, { ends: () => asks.current() && !busy(card) && !holdsWords(card), fold: () => setOpen(false) }) : undefined;
  }, [open, ground]);
  return [open, setOpen];
}
