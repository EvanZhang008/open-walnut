/**
 * An answered decision, on the chat card that asked it, once the answer box is gone (a reload, a Clear): the question,
 * every option greyed with the pick marked, and any typed words, read from the thread by the one reader the Threads page
 * draws it from (org/request-decided.ts decidedOn) and drawn by that page's own parts. After a reload the card must keep
 * the options and the typed answer: "Chose Blue shelf labels" alone, or only "Read", does not show what was decided.
 */
import type { OrgThread } from '@/api/org-threads';
import { DecidedOptions, DecidedQuestion } from '@/components/org/decided-parts';
import type { Decided } from '@/components/org/request-decided';
import { sameWords } from '@/components/org/thread-tldr';
import { CardSaid } from '@/components/org/thread-said-bubble';
import '@/styles/thread-requests.css';

/** `said`: what the card draws already (its words, its head's line), so the question is never asked twice on it. */
export function DecidedOnCard({ t, decided, said }: { t: OrgThread; decided: Decided; said: ReadonlyArray<string | null | undefined> }) {
  const asks = !said.some((s) => sameWords(s, decided.ask));
  return (
    <div className="chat-thread-card-decided" data-testid="chat-thread-card-decided">
      {asks && <DecidedQuestion text={decided.ask} />}
      {decided.chose && <DecidedOptions chose={decided.chose} />}
      {decided.said && <CardSaid m={decided.said} t={t} onShow={null} />}
    </div>
  );
}
