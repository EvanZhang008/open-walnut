/**
 * Between a thread card, the decision it holds and what he sends from it. The decision draws his own answer as the last of its
 * options, in its own box, on every surface (since 2026-12-26); the card's one field at its end
 * (thread-card-field.tsx) is for a card that asks him nothing (card-foot-field.ts).
 */
import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import type { OrgThreadMessage } from '@/api/org-threads';
import type { SentInPlace } from './sent-in-place';
import type { StaySent } from './stay-sent';
import type { CardBox } from './thread-card-boxes-model';
import type { OpenDecision } from './card-field-target';
import { draftHolds, onDraftKeys } from '@/utils/drafts';
import { draftOfAsked, keepAsked, wordsBackFrom } from './thread-box-draft';
import { asksOf, noteAsks } from './words-begun';

export interface CardFieldSlot {
  /** What he sent from a Reply stands in its place (sent-in-place.ts). */
  sent: (s: SentInPlace, on: boolean) => void;
  /** The Request at the card's end has a Reply of its own, for the box `key`, and no longer (`on` false). */
  atEnd: (key: string, on: boolean) => void;
  /** That box, said as the Request is drawn: what stands under it on the card reads it in the same drawing. */
  end: { current: string | null };
  onEnd: (tell: () => void) => () => void;
  /** The card's boxes as they are on the page: what is this card's, where another copy of it is drawn too (foot-sent.ts). */
  ground: { current: Element | null };
  /** The card's open boxes as drawn now (thread-card-boxes.tsx, after holdAbove): a send's reply goes under the box he sees. */
  drawn: { current: CardBox<OrgThreadMessage>[] | null };
  /** A field for the thread stands at the lighter card's foot: with none there the card's menu has the way to write one (thread-light-head.tsx). */
  footed: { current: boolean };
}

/**
 * What stands at the lighter card's foot to write in, by the Requests open on it as it is drawn: a field for a `new` Request with several,
 * a `plain` field for the thread with none, and `none` with one, whose own field is where he writes.
 */
export type FootField = 'new' | 'plain' | 'none';
export const FootFieldContext = createContext<FootField>('new');

/** Provided by a card that has a field at its end. */
export const CardFieldSlotContext = createContext<CardFieldSlot | null>(null);

/** Around the answer of a question that asks him no more, drawn on as it stood before him: none of its choices takes a press, and his words in its field go on. */
export const AskedNoMore = createContext(false);

/** What he answered a decision with, around its choices (thread-decided.ts): the one he picked, none for words of his own. `past`: the thread is past it. */
export interface DecidedWith { pick?: string; past: boolean; /** Another option as his pick, while the agent has written nothing since (core/org/thread-repick.ts). */ change?: (label: string) => Promise<boolean>; /** That one may leave this machine too, on this thread. */ goesOut?: string }
export const DecidedPick = createContext<DecidedWith | undefined>(undefined);
/** Told as the composer inside `at` comes to hold words of his not sent, and as it holds none any more (chat/ReplyComposer.tsx). */
export const WordsInRow = createContext<((at: Element | null, written: boolean) => void) | undefined>(undefined);
/** The same decision's words of his own, typed in its field. */
export const DecidedTyped = createContext<StaySent | undefined>(undefined);

/** Of the box a question stands in: its Reply stands ready for what he types on with after his answer, sent `from` the question's own field (null: no more; thread-box-reply.tsx). */
export const StandReadyContext = createContext<((from: HTMLTextAreaElement | null) => void) | undefined>(undefined);

/**
 * Around a decision in a Request of the lighter card: the Request's own field, which is the decision's last row once he picked or
 * acknowledged it, till he has written under it (RequestCard.tsx). `key` null: it stands elsewhere, or the decision waits and has a field
 * of its own. `draft`: where its words are kept. `onTyped`: his answer was words of his own, which stand in that row.
 */
export interface OwnRow { key: ReactNode; draft: string; onTyped: (on: boolean) => void; /** Puts the decision he answered in the line of what is handled now; null: it stands for no minute. */ fold: (() => void) | null; /** He opened the line it is in: its time alone, as every answer there. */ past: boolean }
export const OwnRowContext = createContext<OwnRow | null>(null);

/** A thread's decision drawn as an item of its own beside the List (the Time view by conversation). */
export const DecisionAloneContext = createContext(false);

/**
 * The question a decision box asks, around its controls: the thread, the question, and the key of its box. `named`: the ask of a task
 * (actions/ask-words.tsx), whose field may be given another key while it asks the same question, and keeps the question beside his words.
 */
export const AskedContext = createContext<{ id: string; asked: OpenDecision; box?: string | undefined; named?: true; /** The id a send from that field names the question with. */ ask?: string | undefined } | null>(null);

/** The key of that question's field: the one his words for it are under, for as long as it is drawn; else `own`. */
export function useKeptKey(own: string): string {
  const of = useContext(AskedContext), question = of?.named ? `${of.id}\n${of.asked.id}` : null;
  const kept = useRef<{ question: string | null; key: string } | null>(null);
  if (kept.current?.question !== question) kept.current = { question, key: (question && draftOfAsked(of!.id, of!.asked)) || own };
  return question === null ? own : kept.current!.key;
}

/**
 * A decision's own field, by its draft key (null: he answered it, or it takes no words). Words he began for this question elsewhere
 * on the card (an earlier version's fields) come into it as it is drawn. One with a key of its own kind (an ask's, a letter's, a
 * Board choice's) is remembered beside the question while it holds words, for when the thread asks it no more (thread-box-draft.ts).
 * Two places may draw one draft, each at another question of the card (the list at the one he reads, the chat at the newest): which one
 * the words are for is said by the field he types in (useTypedFor). Here it is only filled in where nothing says it, or each would
 * write over the other, told of it every time, without end.
 */
export function useDecisionField(draft: string | null): void {
  const of = useContext(AskedContext), past = !!useContext(DecidedPick)?.past;
  useEffect(() => {
    if (!of || !draft || past) return undefined;
    wordsBackFrom(of.id, of.asked, draft, of.box);
    const keep = () => { keepAsked(of.id, of.asked, draft, of.named); if (of.ask) noteAsks(draft, draftHolds(draft) ? asksOf(draft) ?? of.ask : undefined); };
    keep();
    const off = onDraftKeys(keep);
    // Once its composer has put down his last letters.
    return () => { off(); setTimeout(keep, 0); };
  }, [of && JSON.stringify(of), draft, past]); // eslint-disable-line react-hooks/exhaustive-deps -- `of` by what it says
}
/** Told what stands in the field of `draft` (null: it takes no words), and whether his caret is in it: as he types there, his words are for the question this field asks. */
export function useTypedFor(draft: string | null): (value: string, here?: boolean) => void {
  const ask = useContext(AskedContext)?.ask;
  return (value, here) => { if (here && draft && ask && value.trim()) noteAsks(draft, ask); };
}
/**
 * The same, drawn before the field it is for: a box reads the pictures kept under its key as it is mounted, by an effect of its own, so the
 * words and the pictures are under that key by then. In the field's own parent they came after it, and the box showed the words alone.
 */
export function DecisionDraft({ draft }: { draft: string | null }): null { useDecisionField(draft); return null; }

const NONE: readonly SentInPlace[] = [];

/** Made at module level so its doors hold only the setter, never the card's render (useLeanCallback.ts). */
const makeSlot = (setSent: (f: (p: readonly SentInPlace[]) => readonly SentInPlace[]) => void, end: CardFieldSlot['end'] = { current: null }, told = new Set<() => void>()): CardFieldSlot => ({
  atEnd: (key, on) => { if (on) end.current = key; else if (end.current === key) end.current = null; for (const tell of told) tell(); },
  end,
  onEnd: (tell) => { told.add(tell); return () => { told.delete(tell); }; },
  sent: (s, on) => setSent((p) => (on ? [...p, s] : p.filter((x) => x !== s))),
  drawn: { current: null },
  footed: { current: false },
  ground: { current: null },
});

/** Told by the Request at the card's end: the box its open Reply is for; null: it has none. */
export function useReplyAtEnd(key: string | null): void {
  const slot = useContext(CardFieldSlotContext);
  // As it draws: told only once drawn, every card of a list put up its own composer first and took it down again.
  if (slot && key !== null) slot.end.current = key;
  useLayoutEffect(() => {
    if (!slot || key === null) return undefined;
    slot.atEnd(key, true);
    return () => slot.atEnd(key, false);
  }, [slot, key]);
}

/** For what is drawn after the card's boxes: the box the Reply at the card's end is for. */
export function useAtEnd(slot: CardFieldSlot): string | null {
  return useSyncExternalStore(slot.onEnd, () => slot.end.current);
}

/** The card's side: its slot, and what stands sent on the card now (sent-in-place.ts boxesBesideSent). */
export function useCardFieldSlot(): { slot: CardFieldSlot; sent: readonly SentInPlace[] } {
  const [sent, setSent] = useState<readonly SentInPlace[]>(NONE);
  const slot = useMemo(() => makeSlot(setSent), []);
  return { slot, sent };
}
