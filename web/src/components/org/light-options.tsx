/**
 * A decision's options as the lighter card draws them (light-card.ts; 2026-12-27, the page the user picked): one outlined
 * group with a line between its rows. Each row is its number, its label in bold with its detail after it, and "Recommended"
 * as a plain word. His pick has a check where that word stands and the others stay, greyed. The last row is his own answer:
 * the decision's own field, numbered by thread-light-decision.css. What a press does, and which one is his pick, is
 * AskOptions' (ask-options.tsx), the one rendering of a choice; only a decision's parts on such a card draw their rows so
 * (LightOptionsPlace), never the inbox, a Board or the card above a chat.
 */
import { createContext, useContext, type ReactNode } from 'react';
import { RECOMMENDED_WORD } from '@/components/common/option-label';
import { useLightCard } from './light-card';
import { DECISION_FIELD } from './thread-decision-words';

const LightOptionsContext = createContext(false);
/** The options here are a decision's, on a card drawn lighter. */
export const useLightOptions = (): boolean => useContext(LightOptionsContext);

/** Around each part of a card that draws a decision's options: the decision's box, a question kept open, one he answered. */
export function LightOptionsPlace({ children }: { children: ReactNode }) {
  return <LightOptionsContext.Provider value={useLightCard()}>{children}</LightOptionsContext.Provider>;
}

/** The group's class, on the element that holds the options and his own answer. */
export const LIGHT_CHOICES = 'light-choices';

/** What his own answer's field says while it is empty: on a lighter card it is the last of the options. */
export const useOwnAnswerField = (): string => (useLightCard() ? 'Write my own answer' : DECISION_FIELD);

/** What stands in one option's row. Its number and its marks are no part of the button's name. */
export function LightOption({ n, label, detail, recommended, chosen, failed }: { n: number; label: string; detail?: string | undefined; recommended: boolean; chosen: boolean; failed: boolean }) {
  return (<>
    <span className="light-option-n" data-n={n} aria-hidden="true" />
    <span className="light-option-words"><span className="light-option-label">{label}</span>{detail && <> <span className="light-option-detail" aria-hidden="true">{detail}</span></>}</span>
    <span className="light-option-mark" aria-hidden="true">{recommended && <span className="light-option-best">{RECOMMENDED_WORD}</span>}{chosen && <span className="light-option-tick" />}</span>
    {failed && <span className="light-option-failed" role="alert" data-testid="org-thread-ask-failed">Not sent. Try again.</span>}
  </>);
}
