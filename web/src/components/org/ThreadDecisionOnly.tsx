/**
 * A thread's decision by itself: the question, its choices and its field, for a card in the chat that
 * shows the thread's name and words already (sessions/chat-thread-card.tsx, through ThreadRefCard.tsx
 * `decisionOnly`). It is the thread card's own decision box in every kind (CardDecisionBoxes), given no
 * other box, so his choice reads nothing he cannot see here. Words the chat card says already (`said`)
 * are not said again; any other words of the decision are, in place of the card's own where those asked it.
 */
import { useLayoutEffect, useMemo } from 'react';
import type { Task } from '@open-walnut/core';
import { cardView } from '@open-walnut/thread-view';
import type { OrgThread } from '@/api/org-threads';
import type { DecisionOnly } from '@/components/sessions/thread-refs-context';
import { useExperimental } from '@/hooks/useExperimental';
import { STAY_GREYED } from '@/utils/stay-live';
import { sameAsk } from './same-ask';
import { repeatsTitle } from './thread-card-boxes-model';
import { answersChoice } from './ThreadChoiceAnswer';
import { answersLetter } from './ThreadLetterAnswer';
import type { OnFollowUp } from './thread-follow-up-send';
import { CardDecisionBoxes, decisionKindOf } from './thread-card-decision';
import { useCardBoxes } from './thread-card-boxes';
import { storedOfHeld } from './thread-card-boxes-model';
import { heldDecisionOf } from './thread-decision-words';
import { useAckStaysFor } from './ack-stay-store';
import { useLeaveCard } from './useLeaveCard';
import type { OrgThreadsState } from './useOrgThreads';

const flat = (s: string | undefined): string => (s ?? '').replace(/\s+/gu, ' ').trim();

export function ThreadDecisionOnly({ t, owner, shared, state, onFollowUp, now, tasks, said, asked, onSays }: {
  t: OrgThread; owner: Task | undefined; shared: ReadonlySet<string>; state: OrgThreadsState; onFollowUp: OnFollowUp;
  now: number; tasks: readonly Task[];
} & DecisionOnly) {
  const leave = useLeaveCard(state, t.id);
  const oneCard = useExperimental('threads_one_card');
  const askThreads = useExperimental('ask_threads');
  const held = (oneCard || askThreads) && !t.closed && !t.askedIn ? t.heldAsk : undefined;
  const heldItem = held ? owner?.user_status?.actions?.find((i) => i.id === held.id && !i.snoozedUntil) : undefined;
  const kind = decisionKindOf({ t, held: !!held, item: !!heldItem && !!owner, oneCard, letter: answersLetter(t), choice: !t.closed && answersChoice(t) });
  const heldWords = useMemo(() => {
    const w = held ? heldDecisionOf(t, heldItem?.summary ?? held.ask, shared) : null;
    return w && flat(w.detail) === flat(said) ? { ...w, detail: '' } : w;
  }, [held, heldItem?.summary, t, shared, said]);
  const stored = useMemo(() => (held ? storedOfHeld(t, heldWords?.boxReply ?? null) : t), [held, t, heldWords?.boxReply]);
  const view = useMemo(() => cardView(stored, shared, { reply: true }), [stored, shared]);
  const all = useCardBoxes(stored, view, shared, kind ? (kind === 'needs' ? true : 'after') : false, now);
  // The decision's box alone: his messages it answers are in the chat, and so are words the card says.
  const boxes = useMemo(() => {
    if (!all.decision) return { ...all, open: [], earlier: [] };
    const { text, ...rest } = all.decision;
    return { decision: { ...rest, messages: [], ...(text && flat(text) !== flat(said) ? { text } : {}) }, open: [], earlier: [] };
  }, [all, said]);
  // Greyed where it stands after his choice, as a card is (useAckStay.tsx).
  const stay = useAckStaysFor(t.id).stays.get(t.id);
  const greyed = !!stay?.whole;
  const chose = stay?.said ? stay.word : undefined;
  // The card's words asked this, and the thread says it in words written since (thread_update): once, as it stands now
  // (2026-12-23, his own data: a card of 1136 px, the one ask in both versions).
  const drawn = kind === 'needs' ? boxes.decision?.text : kind === 'held' || kind === 'behind' ? heldWords?.detail : undefined;
  const says = !!asked && !!drawn?.trim() && !repeatsTitle(drawn, { title: t.title, question: t.heldAsk?.ask ?? t.ask })
    && sameAsk({ words: said, at: asked.at }, { words: drawn, at: held ? t.reportAsk?.at : t.needsAt });
  useLayoutEffect(() => { onSays?.({ says, ...(chose ? { chose } : {}) }); return () => onSays?.({ says: false }); }, [says, chose, onSays]);
  if (!kind) return null;
  return (
    <div className="org-thread thread-decision-only" data-testid="thread-decision-only" {...(greyed ? STAY_GREYED : {})}>
      <CardDecisionBoxes kind={kind} t={t} owner={owner} boxes={boxes} {...(heldItem ? { heldItem } : {})} heldWords={heldWords} leave={leave} onFollowUp={onFollowUp} state={state}
        box={{ t, now, state, leave, tasks, description: null, describedAbove: true, decides: true, ...(owner ? { node: owner.id } : {}) }} />
    </div>
  );
}
