/**
 * A decision he answered, on the chat card that asked it, once the box he answered in is gone (a reload, his Clear): the
 * question, every option greyed with his pick marked, and the words he typed, read from the thread by the one reader the
 * Threads page draws it from (org/request-decided.ts decidedOn) and drawn by that page's own parts. 2026-12-25: after a
 * reload the options were gone and the card said "Chose 15 November" alone, or only "Read" over an answer he had typed.
 */
import type { OrgThread } from '@/api/org-threads';
import { DecidedOptions, DecidedQuestion } from '@/components/org/card-live-words';
import type { Decided } from '@/components/org/request-decided';
import { sameWords } from '@/components/org/thread-tldr';
import { Bubble } from '@/components/org/thread-bubble';
import '@/styles/thread-requests.css';

const flat = (s: string): string => s.replace(/[*_`]+/g, '').replace(/\s+/g, ' ').trim();

/** `said`: what the card draws already (its words, its head's line), so the question is never asked twice on it. */
export function DecidedOnCard({ t, decided, said }: { t: OrgThread; decided: Decided; said: ReadonlyArray<string | null | undefined> }) {
  const asks = !said.some((s) => !!s && (sameWords(s, decided.ask) || flat(s).includes(flat(decided.ask))));
  return (
    <div className="chat-thread-card-decided" data-testid="chat-thread-card-decided">
      {asks && <DecidedQuestion text={decided.ask} />}
      {decided.chose && <DecidedOptions chose={decided.chose} />}
      {decided.said && <Bubble m={decided.said} t={t} onShow={null} />}
    </div>
  );
}
