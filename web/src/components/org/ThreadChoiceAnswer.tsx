/**
 * The answer on a thread that holds a Board choice (experiment brief_off,
 * src/core/org/choice-thread-model.ts): the choice's own options and its words box, the same
 * OrgInlineAnswer a Board choice is answered with on the Org page. So an answer here is the
 * Board's answer (its route, its delivery to the Board's task), and the Board reads it answered;
 * the thread then reads closed from the server. It goes the moment it is sent and comes back with
 * the reason when the server says no.
 */
import { useState } from 'react';
import type { OrgThread } from '@/api/org-threads';
import { wasTakenBack } from '@/api/kept-writes';
import { AnswerCard } from './answer-card';
import { AnswerHoldHeight, OrgInlineAnswer, type AnswerFailure } from './OrgInlineAnswer';
import type { CardLeave } from './useLeaveCard';
import { useCardGreyed, useChoiceHeld } from './useAckStay';
import { DecidedPick } from './card-field-slot';
import { useAnswerSent } from './useAnswerSent';
import { useDecided } from './useDecided';
import type { OrgAlertView } from './org-channels-model';

/** The thread waits on him for its Board choice: its card answers the choice (core: choice-thread-model.ts holdsChoice). */
export const answersChoice = (t: Pick<OrgThread, 'choice' | 'closed' | 'state'>): boolean =>
  !!t.choice && !t.choice.done && !t.choice.off && !t.closed && t.state === 'needs';

/** `leave`: the card's one path out of his sight (useLeaveCard.ts): his answer takes it away at once. */
export function ThreadChoiceAnswer({ t, leave }: { t: OrgThread; leave?: CardLeave }) {
  const [sent, setSent] = useAnswerSent(t.choice?.again);
  const held = useChoiceHeld(t.id);
  const greyed = useCardGreyed(t.id);
  // One he answered stays on the card as he answered it, whatever came since (thread-decided.ts): its options with it.
  const decided = useDecided(t.id), past = !!decided?.past;
  const [failure, setFailure] = useState<AnswerFailure | undefined>(undefined);
  const c = t.choice!;
  // Held greyed for the stay (useAckStay.tsx): its choices keep their room under the stay's word, no second line.
  if (sent && !held && !past) return <p className="org-thread-stand-in-note" data-testid="org-thread-choice-sent">Answer sent.</p>;
  const ask = t.ask?.trim() || t.title;
  const alert: OrgAlertView = { taskId: c.task ?? c.board, title: t.title, kind: 'needs', source: 'choice', ask };
  return (
    <div className="org-thread-choice" data-testid="org-thread-choice" data-choice-id={c.id} data-board={c.board}>
      <AnswerCard.Provider value={t}><AnswerHoldHeight.Provider value={held || greyed || past}><DecidedPick.Provider value={decided}>
      <OrgInlineAnswer
        greys={!!leave?.greys}
        alert={alert}
        task={undefined}
        summary={ask}
        // Back after a refused answer while it was out of his sight: the reason the card kept.
        failure={wasTakenBack(t.id) ? undefined : failure ?? (leave?.failure?.how === 'answer' ? { message: leave.failure.why } : undefined)}
        choice={{ owner: c.board, id: c.id, title: t.title, options: c.options, ...(c.recommended ? { recommended: c.recommended } : {}) }}
        onAnswer={(_task, said, drewTo) => {
          const gone = leave?.answer(said, drewTo);
          setSent(true);
          setFailure(undefined);
          return (f) => { gone?.(f); if (f) { setSent(false); setFailure(f.undone || wasTakenBack(t.id) ? undefined : f); } };
        }}
      />
      </DecidedPick.Provider></AnswerHoldHeight.Provider></AnswerCard.Provider>
    </div>
  );
}
