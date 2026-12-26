/**
 * Between a thread card, the decision it holds and what he sends from it. The decision draws his own answer as the last of its
 * options, in its own box, on every surface (2026-12-26, the user: "it gives me a few options and the last one is for me to
 * write"); the card's one field at its end (thread-card-field.tsx) is for a card that asks him nothing (card-foot-field.ts).
 */
import { createContext, useContext, useEffect, useMemo, useState } from 'react';
import type { OrgThreadMessage } from '@/api/org-threads';
import type { WordsSend } from './answer-fields';
import type { SentInPlace } from './sent-in-place';
import type { StaySent } from './stay-sent';
import type { CardBox } from './thread-card-boxes-model';
import type { OpenDecision } from './card-field-target';
import { typeOnIn } from '@/utils/composer-caret-keep';
import { onDraftKeys } from '@/utils/drafts';
import { keepAsked, wordsBackFrom } from './thread-box-draft';

export interface CardFieldSlot {
  /** What he sent from a Reply stands in its place (sent-in-place.ts). */
  sent: (s: SentInPlace, on: boolean) => void;
  /** The card's boxes as they are on the page: what is this card's, where another copy of it is drawn too (foot-sent.ts). */
  ground: { current: Element | null };
  /** The card's open boxes as drawn now (thread-card-boxes.tsx, after holdAbove): a send's reply goes under the box he sees. */
  drawn: { current: CardBox<OrgThreadMessage>[] | null };
}

/** Provided by a card that has a field at its end. */
export const CardFieldSlotContext = createContext<CardFieldSlot | null>(null);

/** What he answered a decision with, around its choices (thread-decided.ts): the one he picked, none for words of his own. `past`: the thread is past it. */
export interface DecidedWith { pick?: string; past: boolean }
export const DecidedPick = createContext<DecidedWith | undefined>(undefined);
/** The same decision's words of his own, typed in its field. */
export const DecidedTyped = createContext<StaySent | undefined>(undefined);

/** Where the sentence he types on with after his answer goes: the Reply of the decision he answered, opened (thread-box-reply.tsx). Null: it has none. */
export const TypesOnContext = createContext<{ current: (() => HTMLTextAreaElement | null) | null } | null>(null);

/** A thread's decision drawn as an item of its own beside the List (the Time view by conversation). */
export const DecisionAloneContext = createContext(false);

/** The question a decision box asks, around its controls: the thread, the question, and the key of its box. */
export const AskedContext = createContext<{ id: string; asked: OpenDecision; box?: string | undefined } | null>(null);

/**
 * A decision's own field, by its draft key (null: he answered it, or it takes no words). Words he began for this question elsewhere
 * on the card (an earlier version's fields) come into it as it is drawn. One with a key of its own kind (an ask's, a letter's, a
 * Board choice's) is remembered beside the question while it holds words, for when the thread asks it no more (thread-box-draft.ts).
 */
export function useDecisionField(draft: string | null): void {
  const of = useContext(AskedContext), past = !!useContext(DecidedPick)?.past;
  useEffect(() => {
    if (!of || !draft || past) return undefined;
    wordsBackFrom(of.id, of.asked, draft, of.box);
    const keep = () => keepAsked(of.id, of.asked, draft);
    keep();
    const off = onDraftKeys(keep);
    // Once its composer has put down his last letters.
    return () => { off(); setTimeout(keep, 0); };
  }, [of && JSON.stringify(of), draft, past]); // eslint-disable-line react-hooks/exhaustive-deps -- `of` by what it says
}

/** His answer from a decision's own field: what he types on with goes into its Reply once it is answered (composer-caret-keep.ts), where it has one. */
export function useAnswerSend(send: WordsSend): WordsSend {
  const on = useContext(TypesOnContext);
  return (text, images, draft) => { if (on) typeOnIn(() => on.current?.() ?? null); return send(text, images, draft); };
}

const NONE: readonly SentInPlace[] = [];

/** Made at module level so its doors hold only the setter, never the card's render (useLeanCallback.ts). */
const makeSlot = (setSent: (f: (p: readonly SentInPlace[]) => readonly SentInPlace[]) => void): CardFieldSlot => ({
  sent: (s, on) => setSent((p) => (on ? [...p, s] : p.filter((x) => x !== s))),
  drawn: { current: null },
  ground: { current: null },
});

/** The card's side: its slot, and what stands sent on the card now (sent-in-place.ts boxesBesideSent). */
export function useCardFieldSlot(): { slot: CardFieldSlot; sent: readonly SentInPlace[] } {
  const [sent, setSent] = useState<readonly SentInPlace[]>(NONE);
  const slot = useMemo(() => makeSlot(setSent), []);
  return { slot, sent };
}
