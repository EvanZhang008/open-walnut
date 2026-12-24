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
}

interface Entry { get: () => DecisionSend | null }

export interface CardFieldSlot {
  set: (e: Entry, placeholder: string | null, id: string) => void;
  clear: (e: Entry) => void;
  /** The decision registered now, read at a send: the Reply opened under the decision's own message answers by it (thread-box-reply.tsx). */
  decision: () => DecisionSend | null;
  /** A Reply opened under a message is where he writes now (thread-box-reply.tsx): the card's own field, while it holds nothing, is not drawn beside it. Each open one says so, and takes it back. */
  replying: (on: boolean, card: Element | null) => void;
  /** What he sent from a Reply stands in its place (sent-in-place.ts). */
  sent: (s: SentInPlace, on: boolean) => void;
  /** The card draws each decision's own field too (a card of a task below): the send is registered, its field stays. */
  own?: true;
  /** The card's open boxes as drawn now (thread-card-boxes.tsx, after holdAbove): a send's reply goes under the box he sees. */
  drawn: { current: CardBox<OrgThreadMessage>[] | null };
}

/** Provided by a card that draws its one field (null: none, each decision draws its own). */
export const CardFieldSlotContext = createContext<CardFieldSlot | null>(null);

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
  const on = !!slot && !!s;
  const placeholder = s?.placeholder ?? null;
  const id = s?.id ?? '';
  useLayoutEffect(() => {
    if (!slot || !on) return undefined;
    const me: Entry = { get: () => latest.current };
    slot.set(me, placeholder, id);
    return () => slot.clear(me);
  }, [slot, on, placeholder, id]);
  // After the List's field left the page (its unmount keeps his last words).
  const alone = useContext(DecisionAloneContext), back = !slot && !!id && !!alone;
  useEffect(() => { if (back) wordsBackFrom(alone!.id, alone!.decision, id); }, [back, id]); // eslint-disable-line react-hooks/exhaustive-deps -- once, as it is first drawn
  return !!slot && !slot.own;
}

/** How many of the card's Replies are open, and the card they are in. */
type Replying = { n: number; card: Element | null };
const OWN_FIELD = ':scope > .org-thread-follow.is-card-field, :scope > .ask-card > .ask-card-answer';

/**
 * While a Reply is open: says whether the card's own field holds anything (its focus, words, a picture, a
 * "Not sent"), now and at each change, whoever made it: his keys, a send that came back, another window, a
 * picture kept from before. Read off the field itself, so nothing can come into it unseen. Answers its stop.
 */
function watchField(card: Element, say: (holds: boolean) => void): () => void {
  const read = () => {
    const field = card.querySelector(OWN_FIELD), words = field?.querySelector('textarea');
    say(!!words && (words === document.activeElement || !!words.value.trim() || !!field!.querySelector('img, .org-thread-error')));
  };
  const field = card.querySelector(OWN_FIELD);
  // The words React sets are the textarea's own child text too, so they are seen as his keys are.
  const seen = typeof MutationObserver === 'undefined' || !field ? null : new MutationObserver(read);
  if (field) seen?.observe(field, { childList: true, characterData: true, subtree: true });
  // After the event: at a focus change the new one is not in place yet.
  const later = () => queueMicrotask(read);
  for (const e of FIELD_EVENTS) card.addEventListener(e, later);
  read();
  return () => { seen?.disconnect(); for (const e of FIELD_EVENTS) card.removeEventListener(e, later); };
}
const FIELD_EVENTS = ['input', 'focusin', 'focusout'] as const;

const NONE: readonly SentInPlace[] = [];
type Said = { open: boolean; placeholder: string | null; id: string | null };

/**
 * The slot's two doors, made at module level so they hold only the entry box and the state setter,
 * never the card's render (useLeanCallback.ts: a closure made in a render keeps that render alive).
 */
function makeSlot(entry: { current: Entry | null }, setSaid: (f: (p: Said) => Said) => void, setReplying: (f: (p: Replying) => Replying) => void, setSent: (f: (p: readonly SentInPlace[]) => readonly SentInPlace[]) => void): CardFieldSlot {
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
    replying: (on, card) => setReplying((p) => ({ n: p.n + (on ? 1 : -1), card: card ?? p.card })),
    sent: (s, on) => setSent((p) => (on ? [...p, s] : p.filter((x) => x !== s))),
    drawn: { current: null },
  };
}

/** The card's side: its slot, the decision registered now (read at his send), and whether one is open, with its words while empty and its id. */
export function useCardFieldSlot(): { slot: CardFieldSlot; decision: () => DecisionSend | null; /** The class of a card whose own field gives way to a message's Reply (thread-keys-below.css). */ away: string; /** What stands sent on the card now (sent-in-place.ts boxesBesideSent). */ sent: readonly SentInPlace[] } & Said {
  const entry = useRef<Entry | null>(null);
  const [said, setSaid] = useState<Said>({ open: false, placeholder: null, id: null });
  const [replying, setReplying] = useState<Replying>({ n: 0, card: null });
  const [holds, setHolds] = useState(false);
  const [sent, setSent] = useState<readonly SentInPlace[]>(NONE);
  const at = replying.n > 0 ? replying.card : null;
  useLayoutEffect(() => (at ? watchField(at, setHolds) : undefined), [at]);
  const slot = useMemo(() => makeSlot(entry, setSaid, setReplying, setSent), []);
  return { slot, decision: slot.decision, away: at && !holds ? ' is-replying' : '', sent, ...said };
}
