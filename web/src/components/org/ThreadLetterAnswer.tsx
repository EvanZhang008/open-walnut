/**
 * The answer on a thread that holds a decision letter (experiment letters_as_threads,
 * src/core/org/letter-thread-model.ts): the letter's own buttons and its reply box, the same
 * OrgInlineAnswer every Action needed item answers a letter with. So an answer here is the
 * letter's answer (its route, its delivery to the task that asked), and the inbox reads it
 * answered; the thread then reads answered from the server. It goes the moment it is sent and
 * comes back with the reason when the server says no. A letter that no longer waits (answered in
 * the inbox, its thread not settled yet) has nothing to press: the card then asks as any other does,
 * its question with a field of his own (useAnswersLetter; 2026-12-27: it said "This letter no longer
 * waits for an answer" under Needs you, with no field, and he could only look at it).
 */
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useMinuteValue } from '@/utils/minute-clock';
import type { OrgThread } from '@/api/org-threads';
import { getLetterSnapshot, loadLetters, subscribeLetters } from '@/components/inbox/letter-store';
import { wasTakenBack } from '@/api/kept-writes';
import { AnswerCard } from './answer-card';
import { AnswerHoldHeight, OrgInlineAnswer, type AnswerFailure } from './OrgInlineAnswer';
import type { CardLeave } from './useLeaveCard';
import { useCardGreyed, useChoiceHeld } from './useAckStay';
import { DecidedPick } from './card-field-slot';
import { useAnswerSent } from './useAnswerSent';
import { useDecided } from './useDecided';
import { openLetterFor } from './org-answer-shape';
import type { OrgAlertView } from './org-channels-model';
import { LoadingState } from '@/components/common/EmptyState';
import { asAsked } from './kept-question';

/** The thread, read as it asks him (asAsked), waits on him for its letter: its card answers the letter (core: letter-thread-model.ts holdsLetter). */
export const answersLetter = (t: Pick<OrgThread, 'letter' | 'closed' | 'state'>): boolean =>
  !!t.letter && !t.letter.done && !t.letter.off && !t.closed && t.state === 'needs';

const UNHEARD = () => () => {};

/** Whether the letter of `t` can be answered as a letter: `loading` until the inbox said, and `gone` once it says the letter waits for nothing. */
function useLetterWaits(t: OrgThread, asks: boolean): 'open' | 'loading' | 'gone' {
  // Every card of the list asks this: one with no letter listens to nothing, so a press on another card never draws it (threads-pane-press-draws.test.ts).
  const id = asks ? t.id : '';
  const held = useChoiceHeld(id), greyed = useCardGreyed(id), past = !!useDecided(id)?.past;
  const snap = useSyncExternalStore(asks ? subscribeLetters : UNHEARD, getLetterSnapshot, getLetterSnapshot);
  const [fresh, setFresh] = useState(false);
  useEffect(() => {
    if (!asks) return;
    let alive = true;
    void loadLetters().finally(() => { if (alive) setFresh(true); });
    return () => { alive = false; };
  }, [asks]);
  const letter = asks ? t.letter : undefined;
  // On the minute clock: the letter's grace window ends without a new read of the list.
  const open = useMinuteValue((now) => !!letter && !!openLetterFor(snap.letters, letter.task, now, letter.id));
  // Drawn open in this visit: held greyed, the letter stays as at his press (OrgInlineAnswer LetterAnswer).
  const seen = useRef(false);
  if (open) seen.current = true;
  if (open || ((held || greyed || past) && seen.current)) return 'open';
  return fresh ? 'gone' : 'loading';
}

/** THE one reading of whether the card of `t` is answered by its letter: it asks its letter's question, and the letter still waits (or the inbox has not said yet). Else the card draws its own choices and field. */
export function useAnswersLetter(t: OrgThread): boolean {
  const asked = asAsked(t), asks = answersLetter(asked);
  return useLetterWaits(asked, asks) !== 'gone' && asks;
}

/** `leave`: the card's one path out of his sight (useLeaveCard.ts): his answer takes it away at once. */
export function ThreadLetterAnswer({ t, leave }: { t: OrgThread; leave?: CardLeave }) {
  const [sent, setSent] = useAnswerSent(t.letter?.again);
  const held = useChoiceHeld(t.id);
  const greyed = useCardGreyed(t.id);
  // One he answered stays on the card as he answered it, whatever came since (thread-decided.ts): its options with it.
  const decided = useDecided(t.id), past = !!decided?.past;
  const [failure, setFailure] = useState<AnswerFailure | undefined>(undefined);
  const letter = t.letter!;
  const waits = useLetterWaits(t, true);
  // Held greyed for the stay (useAckStay.tsx): its choices keep their room under the stay's word, no second line.
  if (sent && !held && !past) return <p className="org-thread-stand-in-note" data-testid="org-thread-letter-sent">Answer sent.</p>;
  // Gone, the card draws its own field in this one's place (useAnswersLetter).
  if (waits !== 'open') return <LoadingState size="row" title="Loading the letter…" testId="org-thread-letter-gone" />;
  const ask = t.ask?.trim() || t.title;
  const alert: OrgAlertView = { taskId: letter.task, title: t.title, kind: 'needs', source: 'letter', ask, itemId: letter.id };
  return (
    <div className="org-thread-letter" data-testid="org-thread-letter" data-letter-id={letter.id}>
      <AnswerCard.Provider value={t}><AnswerHoldHeight.Provider value={held || greyed || past}><DecidedPick.Provider value={decided}>
      <OrgInlineAnswer
        greys={!!leave?.greys}
        alert={alert}
        task={undefined}
        summary={ask}
        // Back after a refused answer while it was out of his sight: the reason the card kept.
        failure={wasTakenBack(t.id) ? undefined : failure ?? (leave?.failure?.how === 'answer' ? { message: leave.failure.why } : undefined)}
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
