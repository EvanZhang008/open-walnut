/**
 * A decision's options as the lighter card draws them (light-card.ts): one outlined
 * group with a line between its rows. Each row is its number, its label in bold with its detail after it, and "Recommended"
 * as a plain word after them. The chosen row has a check where its number stood and the others stay, greyed. The last row is the user's own answer:
 * the decision's own field, numbered by thread-light-decision.css. What a press does, and which one is chosen, is
 * AskOptions' (ask-options.tsx), the one rendering of a choice; only a decision's parts on such a card draw their rows so
 * (LightOptionsPlace), never the inbox or a Board. In a tick list (OrgInlineAnswer.tsx) each row has its box where the number stands, and Send is a row under them.
 */
import { createContext, useContext, type ReactNode } from 'react';
import { RECOMMENDED_WORD } from '@/components/common/option-label';
import { useLightCard } from './light-card';
import { DECISION_FIELD } from './thread-decision-words';

const LightOptionsContext = createContext(false);
/** The options here are a decision's, on a card drawn lighter. */
export const useLightOptions = (): boolean => useContext(LightOptionsContext);

/** Around each part of a card that draws a decision's options: the decision's box, a question kept open, an answered one. */
export function LightOptionsPlace({ children }: { children: ReactNode }) {
  return <LightOptionsContext.Provider value={useLightCard()}>{children}</LightOptionsContext.Provider>;
}

/** The group's class, on the element that holds the options and the user's own answer. */
export const LIGHT_CHOICES = 'light-choices';

/** What the own answer's field says while it is empty: on a lighter card it is the last of the options. */
export const useOwnAnswerField = (): string => (useLightCard() ? 'Write my own answer' : DECISION_FIELD);

/** An option's words in its row: its label, its detail, and that it is the recommended one. */
export function LightWords({ label, detail, recommended }: { label: string; detail?: string | undefined; recommended: boolean }) {
  return <span className="light-option-words"><span className="light-option-label">{label}</span>{detail && <> <span className="light-option-detail" aria-hidden="true">{detail}</span></>}{recommended && <> <span className="light-option-best" aria-hidden="true">{RECOMMENDED_WORD}</span></>}</span>;
}

/** At the head of a row: its number, and a check in its place once it is his. */
export const LightMark = ({ n, chosen }: { n?: number; chosen: boolean }) => <span className="light-option-n" data-n={n} aria-hidden="true">{chosen && <span className="light-option-tick" />}</span>;

/** What stands in one option's row. Its number and its marks are no part of the button's name. */
export function LightOption({ n, label, detail, recommended, chosen, failed }: { n: number; label: string; detail?: string | undefined; recommended: boolean; chosen: boolean; failed: boolean }) {
  return (<>
    <LightMark n={n} chosen={chosen} />
    <LightWords label={label} detail={detail} recommended={recommended} />
    {failed && <span className="light-option-failed" role="alert" data-testid="org-thread-ask-failed">Not sent. Try again.</span>}
  </>);
}
