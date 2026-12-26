/** A decision he made, as every card draws it: the question, and what it offered with his pick marked. */
import type { Chose } from '../../../../src/core/org/thread-repick';
import { AskOptions } from './ask-options';
import { useCardIds } from './card-ids';

/** A choice he made is made: these take no press. */
const NO_PICK = async () => false;

/** What it offered, drawn as the options it had while it waited (AskOptions, actions/ask-card.css), greyed: each with its detail, the recommended one and the one he picked marked. */
export function DecidedOptions({ chose }: { chose: Chose }) {
  const recommended = chose.options.find((c) => c.recommended)?.label;
  return (
    <div className="org-decided-options">
      <AskOptions testId="org-thread-decided-options" options={chose.options.map(({ label, detail }) => ({ value: label, label, ...(detail ? { title: detail } : {}) }))} {...(recommended ? { recommended } : {})} chosen={chose.pick ?? ''} disabled onPick={NO_PICK} />
    </div>
  );
}

export function DecidedQuestion({ text }: { text: string }) {
  const said = useCardIds()(text).trim();
  return said ? <p className="org-thread-decided-question" data-testid="org-thread-decided-question">{said}</p> : null;
}

/** Why the agent took the question over it back, in its own words. */
export function TakenBack({ text }: { text: string }) {
  const said = useCardIds()(text).trim();
  return said ? <p className="org-thread-taken-back" data-testid="org-thread-taken-back">{said}</p> : null;
}
