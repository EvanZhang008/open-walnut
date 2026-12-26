/**
 * The door between a thread card's one reply field (thread-card-field.tsx CardField) and the decision
 * the card holds (2026-12-20, the task owner's decision after review r1 of the one-field work: the one
 * field is the CARD's, never a box's). The card provides a slot; the decision that is open in it (the
 * thread's own options and words: thread-card-answer.tsx DecisionChoices; a held ask's, a letter's or a
 * Board choice's words: OrgInlineAnswer.tsx WordsField) registers its words send there and draws no
 * field of its own. A decision that changes kind under his typing (held, a step behind, the thread's
 * own) never moves the field, its focus, caret or words; where his words go was fixed at his first
 * keystroke (card-field-target.ts: a decision no longer open makes them a reply, never an answer).
 * Outside a card with that slot (every other surface) each one draws its own field as before.
 */
import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { OrgThreadMessage } from '@/api/org-threads';
import type { WordsSend } from './answer-fields';
import type { SentInPlace } from './sent-in-place';
import type { StaySent } from './stay-sent';
import type { CardBox } from './thread-card-boxes-model';
import type { OpenDecision } from './card-field-target';
import { wordsBackFrom } from './thread-box-draft';

/** What an open decision takes from the card's one field. */
export interface DecisionSend {
  send: WordsSend;
  /** The field's words while empty for this decision ("Reply to this decision..."). */
  placeholder?: string;
  /** It says its own "Not sent" (OrgInlineAnswer Failed): the card's field says none of its own. */
  saysFailure?: boolean;
  /**
   * Its own field's draft key where it draws one (a held ask's, a letter's, a Board choice's, the thread's
   * own decision's): words he began for it there (the Inbox) come into the card's field once.
   */
  id: string;
  /**
   * He answered it and his answer holds the card: more words of his there are no answer to it (the thread is at work, and
   * sent as one they would read every message of the card). They go as a reply that names its box.
   */
  answered?: boolean;
}

interface Entry { get: () => DecisionSend | null }

export interface CardFieldSlot {
  set: (e: Entry, placeholder: string | null, id: string) => void;
  clear: (e: Entry) => void;
  /** The decision registered now, read at a send: the Reply opened under the decision's own message answers by it (thread-box-reply.tsx). */
  decision: () => DecisionSend | null;
  /** What he sent from a Reply stands in its place (sent-in-place.ts). */
  sent: (s: SentInPlace, on: boolean) => void;
  /** The card's boxes as they are on the page: what is this card's, where another copy of it is drawn too (foot-sent.ts). */
  ground: { current: Element | null };
  /** The card draws each decision's own field too (a card of a task below): the send is registered, its field stays. */
  own?: true;
  /** The card's open boxes as drawn now (thread-card-boxes.tsx, after holdAbove): a send's reply goes under the box he sees. */
  drawn: { current: CardBox<OrgThreadMessage>[] | null };
}

/** Provided by a card that draws its one field (null: none, each decision draws its own). */
export const CardFieldSlotContext = createContext<CardFieldSlot | null>(null);

/** What he answered a decision with, around its choices (thread-decided.ts): the one he picked, none for words of his own. `past`: the thread is past it. */
export interface DecidedWith { pick?: string; past: boolean }
export const DecidedPick = createContext<DecidedWith | undefined>(undefined);
/** The same decision's words of his own, typed in its field. */
export const DecidedTyped = createContext<StaySent | undefined>(undefined);

/** A thread's decision drawn as an item of its own beside the List (the Time view by conversation): the words he began for it on its card come along, once, as it is drawn. Null: nowhere else. */
export const DecisionAloneContext = createContext<{ id: string; decision: OpenDecision } | null>(null);

/**
 * An open decision's words send, registered with the card's one field while it is drawn. True when a
 * card's field takes its words: then it draws no field of its own. `s` null: it takes no words now.
 */
export function useDecisionSend(s: DecisionSend | null): boolean {
  const slot = useContext(CardFieldSlotContext);
  // The newest send of each render, read at his press: the entry itself stays one object while drawn.
  const latest = useRef(s);
  latest.current = s;
  // One he answered takes no words: the card's field is the thread's again.
  const past = !!useContext(DecidedPick)?.past;
  const on = !!slot && !!s && !past;
  const placeholder = s?.placeholder ?? null;
  const id = s?.id ?? '';
  useLayoutEffect(() => {
    if (!slot || !on) return undefined;
    const me: Entry = { get: () => (latest.current?.answered ? null : latest.current) };
    slot.set(me, placeholder, id);
    return () => slot.clear(me);
  }, [slot, on, placeholder, id]);
  // After the List's field left the page (its unmount keeps his last words).
  const alone = useContext(DecisionAloneContext), back = !slot && !!id && !!alone;
  useEffect(() => { if (back) wordsBackFrom(alone!.id, alone!.decision, id); }, [back, id]); // eslint-disable-line react-hooks/exhaustive-deps -- once, as it is first drawn
  return !!slot && !slot.own;
}

const NONE: readonly SentInPlace[] = [];
type Said = { open: boolean; placeholder: string | null; id: string | null };

/**
 * The slot's two doors, made at module level so they hold only the entry box and the state setter,
 * never the card's render (useLeanCallback.ts: a closure made in a render keeps that render alive).
 */
function makeSlot(entry: { current: Entry | null }, setSaid: (f: (p: Said) => Said) => void, setSent: (f: (p: readonly SentInPlace[]) => readonly SentInPlace[]) => void): CardFieldSlot {
  return {
    set: (e, placeholder, id) => {
      entry.current = e;
      setSaid((p) => (p.open && p.placeholder === placeholder && p.id === id ? p : { open: true, placeholder, id }));
    },
    // A kind that goes clears only its own entry: the one that takes its place in the same commit registered after it.
    clear: (e) => {
      if (entry.current !== e) return;
      entry.current = null;
      setSaid((p) => (p.open ? { open: false, placeholder: null, id: null } : p));
    },
    decision: () => entry.current?.get() ?? null,
    sent: (s, on) => setSent((p) => (on ? [...p, s] : p.filter((x) => x !== s))),
    drawn: { current: null },
    ground: { current: null },
  };
}

/** The card's side: its slot, the decision registered now (read at his send), and whether one is open, with its words while empty and its id. */
export function useCardFieldSlot(): { slot: CardFieldSlot; decision: () => DecisionSend | null; /** What stands sent on the card now (sent-in-place.ts boxesBesideSent). */ sent: readonly SentInPlace[] } & Said {
  const entry = useRef<Entry | null>(null);
  const [said, setSaid] = useState<Said>({ open: false, placeholder: null, id: null });
  const [sent, setSent] = useState<readonly SentInPlace[]>(NONE);
  const slot = useMemo(() => makeSlot(entry, setSaid, setSent), []);
  return { slot, decision: slot.decision, sent, ...said };
}
