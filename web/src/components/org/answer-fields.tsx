/**
 * An option the user presses takes with it the words typed for that decision: sent without them, a
 * condition typed under the option is lost and the work begins on the wrong terms.
 *
 * One rule for every place an ask is answered (a thread's own options, a held ask, a letter, a Board
 * choice; in a card's one field, a decision's Reply, a popped card's field, an inbox row): the press
 * sends the FIELD, with the option as what it sends. So the words, pictures and dictation leave by the
 * one way they always leave a composer: the draft is settled, an upload is waited for, and a failed
 * send puts them back. With no words for this decision anywhere, the option goes alone.
 *
 * A card provides one AnswerFields around its options and fields; a composer whose words answer the
 * decision registers there (ReplyComposer `answers`), and each decision's words send goes through
 * `withOption`. Words begun for something else (a reply to another message) stay where they are.
 * Guard: tests/web/answer-fields.test.tsx.
 */
import { createContext, useContext, useEffect, useRef, useState, type RefObject } from 'react';
import type { ImageAttachment } from '@/api/chat';
import { jumpTo } from '@/hooks/scroll-jump';
import { useLeanCallback } from '@/hooks/useLeanCallback';

/**
 * Sends words from a field: true once taken, false keeps them (and their pictures) in it. `draft`: the
 * field's draft, whose record says what was on screen when the words were begun (words-begun.ts).
 */
export type WordsSend = (text: string, images?: ImageAttachment[], draft?: string) => Promise<boolean>;

interface Field { holds: () => boolean; press: () => boolean; typedAt: () => number }

export interface AnswerFields {
  fields: Set<Field>;
  /** The pressed option, while the field it goes with sends: taken by that send, or dropped when the user sends or types directly. */
  option: WordsSend | null;
}

/** On a composer whose mic is open and heard nothing: an option pressed beside it goes alone. */
export const VOICE_EMPTY = 'data-voice-empty';

export const AnswerFieldsContext = createContext<AnswerFields | null>(null);

const make = (): AnswerFields => ({ fields: new Set(), option: null });

/** The fields around this answer: the card's, else (`own`, or none around it) its own, for it to provide. */
export function useAnswerFields(own = false): AnswerFields {
  const around = useContext(AnswerFieldsContext);
  const mine = useState(make)[0];
  return own ? mine : around ?? mine;
}

/** A decision's words send, which carries the pressed option when there is one. */
export const withOption = (at: AnswerFields | null, send: WordsSend): WordsSend => (text, images, draft) => {
  const option = at?.option;
  if (!at || !option) return send(text, images, draft);
  at.option = null;
  return option(text, images);
};

/** An option was pressed: it goes with the words typed for this decision (the field typed in last), else alone. */
export function pressOption(at: AnswerFields | null, answer: WordsSend): void {
  const field = at && [...at.fields].filter((f) => f.holds()).sort((a, b) => b.typedAt() - a.typedAt())[0];
  if (!field) { void answer(''); return; }
  at.option = answer;
  if (!field.press()) at.option = null;
}

/** A composer's side: registered while its words answer the decision (`answers`, read at the press). Returns what its box does when the user types or sends directly. */
export function useAnswerField(box: RefObject<HTMLElement | null>, sendTestId: string, answers: (() => boolean) | undefined): { typed: () => void; sends: () => void } {
  const at = useContext(AnswerFieldsContext);
  const asks = useRef(answers);
  asks.current = answers;
  const last = useRef(0);
  const on = !!answers;
  useEffect(() => {
    if (!at || !on) return undefined;
    const key = () => box.current?.querySelector<HTMLButtonElement>(`[data-testid="${sendTestId}"]`);
    const textarea = () => box.current?.querySelector('textarea');
    const field: Field = {
      // Its send key is on whenever there is something to send (words, a picture, a dictation still coming in).
      holds: () => !!asks.current?.() && (!!textarea()?.value.trim() || (key()?.disabled === false && !box.current?.hasAttribute(VOICE_EMPTY))),
      // Something in it cannot go (an upload that failed, said on it): nothing goes, and the user is taken to it.
      press: () => {
        const k = key(), to = textarea();
        if (k && !k.disabled) { k.click(); return true; }
        if (to) { to.focus({ preventScroll: true }); jumpTo(to, { block: 'nearest' }); }
        return false;
      },
      typedAt: () => last.current,
    };
    at.fields.add(field);
    return () => { at.fields.delete(field); };
  }, [at, on, box, sendTestId]);
  const sends = useLeanCallback(() => { if (at && on) at.option = null; }, [at, on]);
  const typed = useLeanCallback(() => { last.current = Date.now(); if (at && on) at.option = null; }, [at, on]);
  return { typed, sends };
}
