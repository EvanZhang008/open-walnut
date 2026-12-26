/**
 * An answer of his the server took and its agent never got: his message is parked or its batch failed, and
 * until now only its bubble in the chat said so, while the card above had moved on to the next thread
 * (2026-12-23: he would think it was answered). Its thread comes back above the chat, listed until the
 * message is sent again or thrown away, and its card says so with the bubble's own Retry and Discard. After
 * his Retry the card says it is on its way again, until the agent has it or it fails again.
 *
 * The chat's own card he chose on says it too, in the row that says what he chose (LostChoice; 2026-12-24, QA: it
 * went on saying "Chose ..." as if his choice had arrived).
 *
 * Which thread a message was sent on: its queue row's (`thread`, a reload too), else what this page's own
 * send named (noteSentOn). An answer that goes to another task's session is not in this chat's queue.
 */
import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { OrgThread } from '@/api/org-threads';
import type { OptimisticMessage } from '@/components/sessions/SessionChatHistory';
import { parkedWords } from '@/components/sessions/parked-bubbles';
import { isFolderGoneReason } from '@/utils/folder-gone';
import { jumpTo } from '@/hooks/scroll-jump';
import { threadSentOn } from '@/utils/sent-on-thread';
import { STAY_LIVE } from '@/utils/stay-live';
import { lastDecided, type MayBeLost } from '../../../../src/core/org/thread-line-over';
import { lostChoiceOf } from './lost-choice';
import type { OnwardNote } from './top-onward';

export interface UndeliveredAnswer {
  threadId: string; queueId: string;
  /** What he said. */
  text: string;
  /** Why it is not there, and what happens next. */
  words: string;
  /** None: sending it again changes nothing until what its bubble in the chat offers is done. */
  retry?: () => void;
  discard: () => void;
  /** He pressed Retry and it is on its way: nothing to press. */
  sending?: true;
  /** His Discard was not done, and `words` says why. */
  refused?: true;
  /** He threw it away, and its thread has not asked him again yet: nothing to press. */
  thrown?: true;
}

type Bubble = Pick<OptimisticMessage, 'queueId' | 'text' | 'status' | 'parked' | 'waitsFor' | 'waitsForConnection' | 'failedError' | 'autoRetryAt' | 'threadId' | 'serverUndelivered' | 'queueNotice' | 'sentAgain'> & { thread?: { id: string } };
interface Keys { onRetry: (queueId: string) => void; onDelete: (queueId: string) => void }

export const SENDING_AGAIN = 'Sending your answer again\u2026';

/** His answers on threads that did not reach the agent, oldest first; one he sent again is said while on its way. Pure. */
export function undeliveredOf(msgs: readonly Bubble[], keys: Keys): UndeliveredAnswer[] {
  return msgs.flatMap((m): UndeliveredAnswer[] => {
    const threadId = m.thread?.id ?? m.threadId ?? threadSentOn(m.queueId);
    if (threadId && m.sentAgain && (m.status === 'pending' || m.status === 'received' || m.waitsForConnection)) {
      return [{ threadId, queueId: m.queueId, text: m.text, words: SENDING_AGAIN, discard: () => keys.onDelete(m.queueId), sending: true }];
    }
    if (m.status !== 'failed' || m.waitsForConnection || !m.serverUndelivered || !threadId) return [];
    const inChat = !!m.waitsFor || isFolderGoneReason(m.failedError);
    return [{
      threadId, queueId: m.queueId, text: m.text,
      // A Discard the server did not do says why.
      words: m.queueNotice ? m.queueNotice : inChat ? 'Not delivered yet. Your message in the chat below says what it waits for.' : parkedWords(m.failedError, m.autoRetryAt),
      ...(m.queueNotice ? { refused: true as const } : {}),
      ...(inChat ? {} : { retry: () => keys.onRetry(m.queueId) }),
      // The server holds the row whether it is parked or its batch failed: taken off its queue, never only out of sight.
      discard: () => keys.onDelete(m.queueId),
    }];
  });
}

/** undeliveredOf, the same list while nothing it says changes: the top is drawn again only then. */
export function useUndelivered(msgs: readonly Bubble[], { onRetry, onDelete }: Keys): readonly UndeliveredAnswer[] {
  const now = undeliveredOf(msgs, { onRetry, onDelete });
  const key = now.map((u) => `${u.queueId}\n${u.threadId}\n${u.words}`).join('\n\n');
  return useMemo(() => now, [key, onRetry, onDelete]); // eslint-disable-line react-hooks/exhaustive-deps -- `key` is all it says
}

/** Those of the chat around, for its own cards. */
export const ChatUndelivered = createContext<readonly UndeliveredAnswer[]>([]);
/** The one that is his choice on the decision box around. */
export const LostChoiceContext = createContext<UndeliveredAnswer | null>(null);

/** Messages he threw away on this page, by their queue row: his Discard on a card, above the chat or on the bubble. */
const thrown = new Set<string>();
export const noteThrown = (queueId: string): void => { thrown.add(queueId); };
/** The longest a choice he threw away is still said as not delivered, for its thread to ask him again. */
const THROWN_MS = 15_000;
/**
 * `lost`, and after his Discard the one there was: it leaves the queue before its thread asks him again, and the card
 * said "Chose ..." once more in between. One that went out after all says "Chose ..." at once.
 * `said`: the card says what he chose; once it asks him again, nothing of the old choice is kept for the next one.
 */
export function useLostChoice(lost: UndeliveredAnswer | null, said: boolean): UndeliveredAnswer | null {
  const [was, setWas] = useState(lost);
  if (lost ? was !== lost : was && (!said || !thrown.has(was.queueId))) setWas(lost);
  const over = !lost && !!was;
  // Not thrown away after all: his Discard was refused, or he sent it again. Once it goes out the card says "Chose ..." at once.
  const kept = lost && (lost.refused || lost.sending) ? lost.queueId : null;
  useEffect(() => { if (kept) thrown.delete(kept); }, [kept]);
  useEffect(() => {
    if (!over) return;
    const timer = setTimeout(() => setWas(null), THROWN_MS);
    return () => clearTimeout(timer);
  }, [over]);
  return useMemo(() => {
    if (lost || !was) return lost;
    const { retry: _retry, ...rest } = was;
    return { ...rest, thrown: true };
  }, [lost, was]);
}

export const NOT_DELIVERED = 'Not delivered';
/** What a card says of his choice in place of "Chose ...", while it did not arrive. */
export const lostWord = (lost: Pick<UndeliveredAnswer, 'sending'>): string => (lost.sending ? 'Sending again\u2026' : NOT_DELIVERED);

const NONE: readonly UndeliveredAnswer[] = [];
/**
 * `t`, its last answer marked when the chat around knows it did not reach the agent (thread-line-over.ts LostAnswer), so
 * every line of a card that says what he did says that and never "Chose ...": the one under its name, each message's own
 * word, the folded ones. The same object where nothing is lost.
 */
export function useLostMarked<T extends OrgThread | null | undefined>(t: T): T {
  const all = useContext(ChatUndelivered);
  const [of, setOf] = useState<string | null>(null);
  // Marked once: a second reading of a marked thread took the answer before it for the lost one.
  const decided = t && !(t as MayBeLost).lost && (all.length || of) ? lastDecided(t) : undefined, at = decided?.acted.at;
  const now = t && at ? lostChoiceOf(t, decided!.ask, [], all.length ? all : NONE) : null;
  if (now && of !== at) setOf(at!);
  // Through his Discard too, until the thread asks him again.
  const lost = useLostChoice(now, !!at && at === (now ? at : of));
  const word = lost && at ? lostWord(lost) : null;
  return useMemo(() => (t && word && at ? { ...t, lost: { at, word } satisfies MayBeLost['lost'] } as T : t), [t, word, at]);
}

/** His choice that did not arrive, in the place of "Chose ..." in the decision's last row: so, and its keys. */
export function LostChoice({ lost }: { lost: UndeliveredAnswer }) {
  return (
    <span className="lost-choice" data-testid="lost-choice" {...STAY_LIVE}>
      <span className="lost-choice-word" title={lost.words} {...(lost.sending ? { 'data-sending': '' } : lost.refused ? { 'data-refused': '' } : {})}>{lost.refused ? lost.words : lostWord(lost)}</span>
      {!lost.sending && !lost.thrown && <button type="button" className="btn btn-sm btn-ghost btn-danger" data-testid="lost-choice-discard" onClick={lost.discard} {...STAY_LIVE}>Discard</button>}
      {lost.retry && <button type="button" className="btn btn-sm btn-primary" data-testid="lost-choice-retry" onClick={lost.retry} {...STAY_LIVE}>Retry</button>}
    </span>
  );
}

/** The top's list with the threads of those answers in it, first where it lists them no more. Pure. */
export function withUndelivered(list: OrgThread[], all: readonly OrgThread[] | null, undelivered: readonly UndeliveredAnswer[]): OrgThread[] {
  const missing = new Set(undelivered.map((u) => u.threadId));
  for (const t of list) missing.delete(t.id);
  const back = missing.size ? (all ?? []).filter((t) => missing.has(t.id)) : [];
  return back.length ? [...back, ...list] : list;
}

/** What the row says of those whose thread it lists, over what it says of his last answer: the one on show, else the newest. Pure. */
export function undeliveredNote(all: readonly UndeliveredAnswer[], list: readonly Pick<OrgThread, 'id'>[], shown: string | undefined): OnwardNote | null {
  const listed = all.filter((u) => list.some((t) => t.id === u.threadId));
  const undelivered = listed.filter((u) => !u.sending);
  if (!undelivered.length && listed.length) return { id: listed[listed.length - 1]!.threadId, word: SENDING_AGAIN };
  const last = undelivered.find((u) => u.threadId === shown) ?? undelivered[undelivered.length - 1];
  if (!last) return null;
  return { id: last.threadId, word: undelivered.length > 1 ? `${undelivered.length} answers not delivered` : 'Answer not delivered', refused: true, ...(undelivered.length > 1 ? { several: true } : {}) };
}

/** On the card itself, over everything else it says; come while its card floats, that starts at it. */
export function UndeliveredNotice({ answers }: { answers: readonly UndeliveredAnswer[] }) {
  const ref = useRef<HTMLDivElement>(null);
  const first = answers[0]?.queueId;
  useLayoutEffect(() => { if (first && ref.current?.closest('.top-row-float')) jumpTo(ref.current, { block: 'start' }); }, [first]);
  if (!answers.length) return null;
  return (
    <div ref={ref} className="top-undelivered" role="alert" data-testid="top-undelivered">
      {answers.map((u) => (
        <div key={u.queueId} className="top-undelivered-answer" {...(u.sending ? { 'data-sending': '' } : {})}>
          <p><span className="top-undelivered-said">{`Your answer: ${u.text}`}</span><span className="top-undelivered-why">{u.words}</span></p>
          {!u.sending && <div className="session-msg-queued-actions">
            {u.retry && <button type="button" className="btn btn-sm btn-primary" data-testid="top-undelivered-retry" onClick={u.retry}>Retry</button>}
            <button type="button" className="btn btn-sm btn-ghost btn-danger" data-testid="top-undelivered-discard" onClick={u.discard}>Discard</button>
          </div>}
        </div>
      ))}
    </div>
  );
}
