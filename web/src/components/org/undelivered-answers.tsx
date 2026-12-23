/**
 * An answer of his the server took and its agent never got: his message is parked or its batch failed, and
 * until now only its bubble in the chat said so, while the card above had moved on to the next thread
 * (2026-12-23: he would think it was answered). Its thread comes back above the chat, listed until the
 * message is sent again or thrown away, and its card says so with the bubble's own Retry and Discard. After
 * his Retry the card says it is on its way again, until the agent has it or it fails again.
 *
 * Which thread a message was sent on: its queue row's (`thread`, a reload too), else what this page's own
 * send named (noteSentOn). An answer that goes to another task's session is not in this chat's queue.
 */
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { OrgThread } from '@/api/org-threads';
import type { OptimisticMessage } from '@/components/sessions/SessionChatHistory';
import { parkedWords } from '@/components/sessions/parked-bubbles';
import { isFolderGoneReason } from '@/utils/folder-gone';
import { jumpTo } from '@/hooks/scroll-jump';
import { threadSentOn } from '@/utils/sent-on-thread';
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
}

type Bubble = Pick<OptimisticMessage, 'queueId' | 'text' | 'status' | 'parked' | 'waitsFor' | 'waitsForConnection' | 'failedError' | 'autoRetryAt' | 'threadId' | 'serverUndelivered' | 'queueNotice'> & { thread?: { id: string } };
interface Keys { onRetry: (queueId: string) => void; onDelete: (queueId: string) => void }

const NONE: ReadonlySet<string> = new Set();
export const SENDING_AGAIN = 'Sending your answer again\u2026';

/** His answers on threads that did not reach the agent, oldest first; `retried`: those he sent again, said while on their way. Pure. */
export function undeliveredOf(msgs: readonly Bubble[], keys: Keys, retried: ReadonlySet<string> = NONE): UndeliveredAnswer[] {
  return msgs.flatMap((m): UndeliveredAnswer[] => {
    const threadId = m.thread?.id ?? m.threadId ?? threadSentOn(m.queueId);
    if (threadId && retried.has(m.queueId) && (m.status === 'pending' || m.status === 'received' || m.waitsForConnection)) {
      return [{ threadId, queueId: m.queueId, text: m.text, words: SENDING_AGAIN, discard: () => keys.onDelete(m.queueId), sending: true }];
    }
    if (m.status !== 'failed' || m.waitsForConnection || !m.serverUndelivered || !threadId) return [];
    const inChat = !!m.waitsFor || isFolderGoneReason(m.failedError);
    return [{
      threadId, queueId: m.queueId, text: m.text,
      // A Discard the server did not do says why.
      words: m.queueNotice ? m.queueNotice : inChat ? 'Not delivered yet. Your message in the chat below says what it waits for.' : parkedWords(m.failedError, m.autoRetryAt),
      ...(inChat ? {} : { retry: () => keys.onRetry(m.queueId) }),
      // The server holds the row whether it is parked or its batch failed: taken off its queue, never only out of sight.
      discard: () => keys.onDelete(m.queueId),
    }];
  });
}

/** undeliveredOf, the same list while nothing it says changes: the top is drawn again only then. */
export function useUndelivered(msgs: readonly Bubble[], { onRetry, onDelete }: Keys): readonly UndeliveredAnswer[] {
  const [retried, setRetried] = useState(NONE);
  const now = undeliveredOf(msgs, { onRetry: (id) => { setRetried((was) => new Set(was).add(id)); onRetry(id); }, onDelete }, retried);
  const key = now.map((u) => `${u.queueId}\n${u.threadId}\n${u.words}`).join('\n\n');
  return useMemo(() => now, [key, onRetry, onDelete]); // eslint-disable-line react-hooks/exhaustive-deps -- `key` is all it says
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
          <p><span className="top-undelivered-said">{`Your answer: ${u.text}`}</span><span className="session-msg-failed-badge">{u.words}</span></p>
          {!u.sending && <div className="session-msg-queued-actions">
            {u.retry && <button type="button" className="btn btn-sm btn-primary" data-testid="top-undelivered-retry" onClick={u.retry}>Retry</button>}
            <button type="button" className="btn btn-sm btn-ghost btn-danger" data-testid="top-undelivered-discard" onClick={u.discard}>Discard</button>
          </div>}
        </div>
      ))}
    </div>
  );
}
