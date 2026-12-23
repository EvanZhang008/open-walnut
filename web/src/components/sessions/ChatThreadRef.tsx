/**
 * One reference in a chat (experiment threads_ref_cards): a thread of another task, under the reply
 * that names it. Open, it is that thread's whole card (the host's `refCard`, org/ThreadRefCard.tsx),
 * its newest entry alone until he asks for more; closed, one row of the chat card's frame: state,
 * title, the latest line and the task. The task's name is the one control that leaves for the task.
 *
 * The chat's newest reference to a thread opens by itself, decided once as the row is first drawn: a
 * newer one drawn later never shuts it, so nothing moves under his eyes.
 */
import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { backingNode } from '@open-walnut/thread-groups';
import { sharedAnswers } from '@open-walnut/thread-view';
import { useStoreTask } from '@/contexts/TasksContext';
import { useOpenTask } from '@/hooks/useOpenTask';
import { jumpTo } from '@/hooks/scroll-jump';
import { useTaskTitle } from '@/components/transfer/TransferLinks';
import { useOrgThreads } from '@/components/org/useOrgThreads';
import { threadBadge } from '@/components/org/thread-badge';
import { useAtWork } from '@/components/org/at-work-hooks';
import { ThreadState } from '@/components/org/ThreadState';
import { CardHeadName, useHeadBadge, useHeadLine, useNamedStatus } from '@/components/org/ConversationStatus';
import { drawnOnFoldedRow } from '@/components/org/thread-tldr';
import { FROM_BELOW } from '@/components/org/thread-origin';
import { useMinuteNow } from '@/utils/minute-clock';
import { STAY_LIVE } from '@/utils/stay-live';
import { LightRowTail } from './chat-thread-card-light';
import { ChatCardHoldContext } from './chat-card-reply';
import { ReplyThreadContext } from './reply-thread-line';
import { refLineOf, THREAD_LOADING, THREAD_NOT_LISTED, type DrawnRef } from './thread-refs-model';
import { isNewestRefRow, putRefRow, relookThreadRef, unpickRef } from './thread-refs-store';
import { useRowDisclosure } from './row-disclosure';

export function ChatThreadRef({ chat, at, rowKey, rowMs, opensByItself, focus }: {
  chat: string;
  at: DrawnRef & { clicked: boolean };
  /** The reply row: its own key and time (ms). */
  rowKey: string;
  rowMs: number;
  /** The reply wrote a line for this thread, and names few enough for their cards to open by themselves. */
  opensByItself: boolean;
  /** A click on its id asked for it: opened whole and brought into view, once per `n`. */
  focus: { id: string; n: number } | null;
}) {
  const { id, node } = at;
  const Card = useContext(ReplyThreadContext)?.refCard;
  const state = useOrgThreads(node, true);
  const t = state.threads?.find((x) => x.id === id && !x.owner);
  const name = useTaskTitle(node) ?? node;
  const backing = backingNode(useStoreTask(node) ?? undefined);
  const openTask = useOpenTask();
  const now = useMinuteNow();
  const working = useAtWork();
  // The state its open card says (OrgThreads.tsx ThreadCard), from the same inputs: folding never changes it.
  const shared = useMemo(() => sharedAnswers(state.threads ?? []), [state.threads]);
  const badge = useHeadBadge(t ? threadBadge(t, true, now, working, backing, shared) : null, useNamedStatus(t, shared, now));

  // Not there, or the closed record a move or a merge left behind: where it lives now is looked up.
  const missing = !!state.threads && (!t || !!t.movedTo || !!t.mergedInto);
  useEffect(() => { if (missing) relookThreadRef(chat, at.asked); }, [missing, chat, at.asked]);

  // Every row of the commit is noted before any row asks (layout effects first), so the newest is known.
  // Only a row that may open: a later mention of the thread never keeps its card shut.
  useLayoutEffect(() => (opensByItself ? putRefRow(chat, id, rowKey, rowMs) : undefined), [opensByItself, chat, id, rowKey, rowMs]);
  const [newest, setNewest] = useState(false);
  useEffect(() => { if (opensByItself && isNewestRefRow(chat, id, rowMs)) setNewest(true); }, [opensByItself, chat, id, rowMs]);
  // His own choice on this row wins over how it opens by itself.
  const [openedByHim, setOpenedByHim] = useRowDisclosure(`thread-ref-open\n${rowKey}\n${id}`, false);
  const [shutByHim, setShutByHim] = useRowDisclosure(`thread-ref-shut\n${rowKey}\n${id}`, false, { trueIs: 'shut' });
  const [whole, setWhole] = useRowDisclosure(`thread-ref-whole\n${rowKey}\n${id}`, false);
  const open = at.clicked || openedByHim || (newest && !shutByHim);

  // The chat stops following its end while the card changes height, so it stays where he pressed.
  const hold = useContext(ChatCardHoldContext);
  const held = () => { const release = hold?.(); if (release) requestAnimationFrame(() => requestAnimationFrame(release)); };
  const show = () => { held(); setOpenedByHim(true); setShutByHim(false); setWhole(true); };
  const shut = () => { held(); if (at.clicked) { unpickRef(rowKey, at.asked); return; } setOpenedByHim(false); setShutByHim(true); setWhole(false); };

  // A click on its id: open whole, into view, marked a moment.
  const ref = useRef<HTMLDivElement>(null);
  const focusN = focus?.id === id ? focus.n : 0;
  const done = useRef(0);
  const [marked, setMarked] = useState(false);
  useEffect(() => {
    if (!focusN || done.current === focusN || !t) return;
    done.current = focusN;
    show();
    setMarked(true);
    requestAnimationFrame(() => requestAnimationFrame(() => { if (ref.current) jumpTo(ref.current, { block: 'nearest' }); }));
  }, [focusN, t]);
  useEffect(() => {
    if (!marked) return undefined;
    const timer = setTimeout(() => setMarked(false), 1600);
    return () => clearTimeout(timer);
  }, [marked]);

  // Closed, the row names its thread as every card head does (card-head-name-guard.test.ts): its line under the title.
  const headDrawn = drawnOnFoldedRow();
  const headLine = useHeadLine(t, { drawn: headDrawn }, open);
  const shell = { ref, className: 'chat-thread-ref', 'data-testid': 'chat-thread-ref', 'data-thread-ref': id, 'data-owner': node, ...(marked ? { 'data-focused': 'true' } : {}) };

  if (open && Card) {
    return (
      <div {...shell} data-open="true">
        <Card viewer={chat} node={node} id={id} below={at.below} {...(whole || at.clicked ? {} : { compact: () => { held(); setWhole(true); } })}
          end={<button type="button" className="btn btn-link btn-link-inline btn-link-quiet" data-testid="chat-thread-ref-fold" onClick={shut}>Show less</button>} />
      </div>
    );
  }
  const from: ReactNode = node === chat ? null : (
    <span className="org-thread-from chat-thread-ref-from" data-testid="chat-thread-ref-from">
      {FROM_BELOW}{' '}
      <button type="button" className="btn btn-link btn-link-inline" data-testid="chat-thread-ref-owner" title={`Open ${name}`} {...STAY_LIVE}
        onClick={(e) => { e.stopPropagation(); openTask(node); }}>{name}</button>
    </span>
  );
  // Its list not read, or without it: the row stands all the same, so nothing the reply said is lost.
  const away = t ? null : state.error ?? (missing ? THREAD_NOT_LISTED : THREAD_LOADING);
  return (
    <div {...shell} data-open="false">
      <section className="chat-thread-card chat-thread-ref-row" data-testid="chat-thread-ref-row" data-light="true" onClick={t ? show : undefined}>
        <div className="chat-thread-card-head">
          {t && badge && <ThreadState badge={badge} threadId={t.id} />}
          {t && (
            <span className="chat-thread-card-title">
              <button type="button" className="btn btn-link btn-link-inline btn-link-quiet" data-testid="chat-thread-ref-title" aria-expanded={false} title="Open this thread here"
                onClick={(e) => { e.stopPropagation(); show(); }}>{t.title}</button>
            </span>
          )}
          <LightRowTail words={away ?? (headLine ? '' : refLineOf(t!))} latest={null} replyKey={from} />
        </div>
        {t && <CardHeadName t={t} drawn={headDrawn} line={headLine} />}
      </section>
    </div>
  );
}
