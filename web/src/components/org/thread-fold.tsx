/**
 * A Threads card folded by its × (NoticeClose) to one line in its list: its group's dot and word,
 * its title and Show (actions/AskFold.tsx). It never acknowledges, snoozes or closes the thread; a
 * card that moves to another group or holds a new ask opens again by itself. Both kinds of card
 * fold this way: the node's own (OrgThreads ThreadCard) and a thread of a task below
 * (PoppedThreadCard). The top of a chat folds as a whole instead (TopThread's ×).
 *
 * With experiment threads_fold_by_state a card also starts folded by the word it shows
 * (thread-fold-default.ts): his Show or × wins and is kept, and its line says when a reply waits
 * unread (the unread dot) with the newest words.
 */
import { useEffect, useState } from 'react';
import type { OrgThread } from '@/api/org-threads';
import { AskFoldLine, FOLD_WORDS, keepAskFolds, useAskFold } from '@/components/actions/AskFold';
import { useExperimental, useExperimentalFlags } from '@/hooks/useExperimental';
import { ThreadState } from './ThreadState';
import type { ThreadBadge } from './thread-badge';
import { holdingAckRead } from '@open-walnut/thread-view';
import { cardStartsFolded, foldGroupOf, inTurn, unreadNewsOf, type FoldPlace } from './thread-fold-default';
import { cardStreamIn } from './card-stream-model';
import { useSessionStatusOf } from '@/hooks/useSessionStatus';
import type { StoredSessionStatus } from '@/stores/session-status-store';

const runningOf = (s: StoredSessionStatus | null): boolean => s?.process_status === 'running';
/**
 * Whether session `sid` runs a turn now, redrawing its reader only when that changes: every status
 * write is a new snapshot, so a card reading the whole status drew again for each one of a turn.
 */
export const useSessionRunning = (sid: string | null | undefined): boolean => useSessionStatusOf(sid, runningOf);

/**
 * How many thread cards keep his fold, and as many his Show. A lead can hold a few hundred open
 * threads, and with threads_fold_by_state every quiet card he opens is a Show kept by its id. A
 * usual pair (a 15-character thread id and a signature like "waiting||") is 32 characters, so 240
 * fill about 7,700 of the 8,000 a keyed view may hold (view-memory VIEW_IDS_CHARS, under the
 * server's 8 KB per pref); longer ids leave room for fewer, and the oldest go first.
 */
export const THREAD_FOLDS_MAX = 240;
keepAskFolds('org-thread', THREAD_FOLDS_MAX);

/**
 * The card's fold, kept per thread until its group, its held ask or the decision it asks changes
 * (useAskFold drops it then, so a thread back in Needs you with a new question opens). A card the
 * user opened from a chat's thread link (`focused`) opens too, so its focus mark shows on the card.
 * With threads_fold_by_state on, a card with no choice of his starts as its word's rule says
 * (`place`: where the list draws it); `line`: a card that is one line already (a merged record)
 * never starts folded. `byState` tells the card its folded line says the news. With
 * threads_holding_ack in force his fold holds only for the words it showed when he folded it: newer
 * words he has not read open it again (useAskFold `news`).
 *
 * While the card's answer is on its way (inTurn: its words written now, `live`, the card's own read of
 * the stream, or its session `sid` in a turn while his message on it waits), the default of the word
 * the turn gives it (Working) never folds a card he had open: it stays as it was drawn before the
 * turn, and is kept open as his Show is kept, until its word changes again (2026-12-11: a card he followed up folded to its one
 * line for 12.5 s while its words were written). His own fold and Show still win; a card folded
 * before the turn stays one line. `room`: with threads_card_stream in force, the card keeps its
 * head's latest line's room through the turn (card-live-words.tsx LiveLatestRoom).
 */
export function useThreadFold(t: OrgThread, badge: ThreadBadge, on: boolean, { focused = false, place, line = false, live = false, sid }: { focused?: boolean; place?: FoldPlace; line?: boolean; live?: boolean; sid?: string } = {}) {
  const byState = useExperimental('threads_fold_by_state');
  const group = byState ? foldGroupOf(badge) : badge.group;
  const starts = byState ? !line && cardStartsFolded(badge, place) : undefined;
  // threads_holding_ack in force: his fold holds for the words the card showed then (unreadNewsOf).
  const fold = useAskFold('org-thread', on ? t.id : '', `${group}|${t.heldAsk?.id ?? ''}|${t.ask_id ?? ''}`, undefined, starts, holdingAckRead() ? unreadNewsOf(t) : undefined);
  const { folded, byDefault, show } = fold;
  const turn = inTurn(t, live, useSessionRunning(sid));
  // How it was drawn before the turn: read only in a turn, when the rule would fold it anew.
  const [was, setWas] = useState(folded);
  useEffect(() => { if (!turn && was !== folded) setWas(folded); }, [turn, folded, was]);
  const kept = turn && byDefault && !was;
  useEffect(() => { if ((focused && folded) || kept) show(); }, [focused, folded, kept, show]);
  // threads_card_stream in force: the head keeps its latest line's room through the turn.
  const room = cardStreamIn(useExperimentalFlags()) && turn;
  return { ...fold, folded: folded && !kept, byDefault: byDefault && !kept, byState, room };
}

export const THREAD_CLOSE_LABEL = 'Fold it to one line in this list: the thread stays as it is';

/**
 * `latest` (experiment threads_reply_is_card): the row reads "subject \u00b7 latest", the subject
 * whole (it wraps), the latest line giving way with an ellipsis, on the next line when a short part of
 * it would be all that fits beside the subject; Show opens the card to read it whole.
 * `unread` (threads_fold_by_state): a reply he has not read waits on it, the one unread dot every
 * list uses (.task-unread-dot) before Show. `byDefault`: folded by its word's rule, not by him.
 * `writing` (threads_card_stream): its session writes its words now; the line keeps its one line and
 * says so with the quiet "Writing" mark the open card's live entry uses. It never opens by itself.
 */
export function ThreadFoldedItem({ t, badge, onShow, latest, unread = false, byDefault = false, writing = false }: { t: OrgThread; badge: ThreadBadge; onShow: () => void; latest?: string | null; unread?: boolean; byDefault?: boolean; writing?: boolean }) {
  const words = latest
    ? (<span className="org-thread-folded-words" data-testid="org-thread-folded-words">
        <span className="org-thread-folded-subject" data-testid="org-thread-title">{t.title}</span>
        <span className="org-thread-folded-latest" data-testid="org-thread-folded-latest" title={latest}>
          <span className="org-thread-folded-sep" aria-hidden="true">{' \u00b7 '}</span><span data-testid="org-thread-latest">{latest}</span>
        </span>
      </span>)
    : <span className={FOLD_WORDS} data-testid="org-thread-title">{t.title}</span>;
  return (
    <li className="org-thread-folded" data-testid="org-thread" data-thread-id={t.id} data-state={t.closed ? 'closed' : t.state} data-group={badge.group} data-user-folded="true" data-fold-default={byDefault ? 'true' : undefined} data-unread={unread ? 'true' : undefined} data-writing={writing ? 'true' : undefined}>
      <AskFoldLine testId="org-thread-folded" showTestId="org-thread-show" onShow={onShow} title="Show this thread's card"
        mark={<ThreadState badge={badge} threadId={t.id} />} words={words}
        extra={unread || writing ? (<>
          {writing && <span className="session-working-label org-thread-folded-writing" data-testid="org-thread-folded-writing">Writing</span>}
          {unread && <i className="task-unread-dot org-thread-folded-unread" role="img" aria-label="A reply you have not read" title="A reply you have not read" data-testid="org-thread-folded-unread" />}
        </>) : undefined} />
    </li>
  );
}
