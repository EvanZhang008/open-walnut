/**
 * The door between a thread card's one reply field (thread-card-field.tsx CardField) and the decision
 * the card holds (2026-12-20, the task owner's decision after review r1 of the one-field work: the one
 * field is the CARD's, never a box's). The card provides a slot; the decision that is open in it (the
 * thread's own options and words: thread-card-answer.tsx DecisionChoices; a held ask's, a letter's or a
 * Board choice's words: OrgInlineAnswer.tsx WordsField) registers its words send there and draws no
 * field of its own. The card's field reads the slot at his send, so a decision that changes kind under
 * his typing (held, a step behind, the thread's own) only changes where the next send goes: the field
 * itself, its focus, caret and words never move. Outside a card with that slot (every other surface)
 * each one draws its own field as before.
 */
import { createContext, useContext, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ImageAttachment } from '@/api/chat';

/** Sends words from a field: true once taken, false keeps them (and their pictures) in it. */
export type WordsSend = (text: string, images?: ImageAttachment[]) => Promise<boolean>;

/** What an open decision takes from the card's one field. */
export interface DecisionSend {
  send: WordsSend;
  /** The field's words while empty for this decision ("Reply to this decision..."). */
  placeholder?: string;
  /** It says its own "Not sent" (OrgInlineAnswer Failed): the card's field says none of its own. */
  saysFailure?: boolean;
}

interface Entry { get: () => DecisionSend | null }

export interface CardFieldSlot { set: (e: Entry, placeholder: string | null) => void; clear: (e: Entry) => void }

/** Provided by a card that draws its one field (null: none, each decision draws its own). */
export const CardFieldSlotContext = createContext<CardFieldSlot | null>(null);

/**
 * An open decision's words send, registered with the card's one field while it is drawn. True when a
 * card's field takes its words: then it draws no field of its own. `s` null: it takes no words now.
 */
export function useDecisionSend(s: DecisionSend | null): boolean {
  const slot = useContext(CardFieldSlotContext);
  // The newest send of each render, read at his press: the entry itself stays one object while drawn.
  const latest = useRef(s);
  latest.current = s;
  const on = !!slot && !!s;
  const placeholder = s?.placeholder ?? null;
  useLayoutEffect(() => {
    if (!slot || !on) return undefined;
    const me: Entry = { get: () => latest.current };
    slot.set(me, placeholder);
    return () => slot.clear(me);
  }, [slot, on, placeholder]);
  return !!slot;
}

type Said = { open: boolean; placeholder: string | null };

/**
 * The slot's two doors, made at module level so they hold only the entry box and the state setter,
 * never the card's render (useLeanCallback.ts: a closure made in a render keeps that render alive).
 */
function makeSlot(entry: { current: Entry | null }, setSaid: (f: (p: Said) => Said) => void): CardFieldSlot {
  return {
    set: (e, placeholder) => {
      entry.current = e;
      setSaid((p) => (p.open && p.placeholder === placeholder ? p : { open: true, placeholder }));
    },
    // A kind that goes clears only its own entry: the one that takes its place in the same commit registered after it.
    clear: (e) => {
      if (entry.current !== e) return;
      entry.current = null;
      setSaid((p) => (p.open ? { open: false, placeholder: null } : p));
    },
  };
}

/** The card's side: its slot, the decision registered now (read at his send), and whether one is open with its words while empty. */
export function useCardFieldSlot(): { slot: CardFieldSlot; decision: () => DecisionSend | null; open: boolean; placeholder: string | null } {
  const entry = useRef<Entry | null>(null);
  const [said, setSaid] = useState<Said>({ open: false, placeholder: null });
  const slot = useMemo(() => makeSlot(entry, setSaid), []);
  return { slot, decision: () => entry.current?.get() ?? null, ...said };
}
