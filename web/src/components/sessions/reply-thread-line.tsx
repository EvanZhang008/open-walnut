/**
 * The thread line under a chat message (experiment reply_thread_line; 2026-11-20, the user,
 * translated: "every time I reply I can't tell which one I replied to ... click it and jump to that
 * thread"): one line of the bubble's own small gray type, a curved arrow and the thread title under his message,
 * right-aligned, and the same with " · <task>" under the answer, left-aligned, in place of the
 * About pills. One click opens that thread on the Threads of the node that holds it, scrolled to
 * it. The thread is the one the row carries (src/core/org/reply-thread.ts): the one Walnut filed
 * his message under, never a guess here.
 *
 * The chat's host (the Org page's node, a task's session panel) says whose chat it is and how its
 * own Threads come into view; a thread held elsewhere (moved on, a task's below) opens there.
 */
import { createContext, useContext, type ComponentType } from 'react';
import type { ReplyThread } from '@open-walnut/reply-thread';
import { useExperimental } from '@/hooks/useExperimental';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { useOpenTask } from '@/hooks/useOpenTask';
import { useTaskTitle } from '@/components/transfer/TransferLinks';
import { askThreadFocus, topShows } from '@/components/org/thread-focus';
import { useOpenThread } from '@/components/org/open-thread';
import { log } from '@/utils/log';
import type { LiveThread } from './hidden-card-lines-model';
import type { ChatCardReplyFieldProps } from './chat-card-reply-model';
import '@/styles/reply-thread-line.css';
import { STAY_LIVE } from '@/utils/stay-live';

export interface ReplyThreadHost {
  /** The task whose chat this is. */
  chat: string;
  /** Bring this chat's own Threads into view. */
  showOwn: () => void;
  /** The node that may back its own threads (backingNode of the chat's task: none for an org lead), as its list passes it. */
  backing?: string;
  /**
   * The field a chat thread card's Reply opens (chat-card-reply-row.tsx ChatCardReplyRow), given by
   * the panel that hosts the chat: the composer and its tree stay out of what the chat history
   * imports (tests/web/route-location-readers-ratchet.test.ts, row-disclosure-ratchet.test.ts). None:
   * the cards draw no Reply. One component for the app's life, so the host never moves with it.
   */
  replyField?: ComponentType<ChatCardReplyFieldProps>;
}

/** One of the chat's threads as the host read it (the one shape, hidden-card-lines-model.ts LiveThread). */
export type HostThread = LiveThread;

/**
 * Whose chat this is and how to open its Threads. Its value moves only with the chat, never with the
 * threads: the chat's history and every message read it, and a value that changed on each read of the
 * threads drew them all again for a send (2026-12-02, an Org node's chat drew its history 3 more
 * times for the thread a send opens).
 */
export const ReplyThreadContext = createContext<ReplyThreadHost | null>(null);

/**
 * The chat's threads as last read (useOrgThreads), so a title renamed since the rows came reads new;
 * `was` the ids merged into each, `movedTo` the task one moved on to (OrgThread). Read by the two
 * leaves that print a thread's title (ReplyThreadLine, hidden-card-lines.tsx), never by the chat.
 */
export const ReplyThreadsContext = createContext<ReadonlyArray<HostThread> | null>(null);

/** Is the line drawn at all (the experiment)? Off: the chat looks as it always did. */
export function useReplyThreadLineOn(): boolean {
  return useExperimental('reply_thread_line');
}

/** Open a thread where it is kept: this chat's own Threads, or the node or task that holds it now. */
export function useOpenReplyThread(): (t: ReplyThread) => void {
  const host = useContext(ReplyThreadContext);
  const openThread = useOpenThread();
  return useLeanCallback((t: ReplyThread) => {
    if (!host || t.gone) return;
    const node = t.node ?? host.chat;
    log.info('reply-thread', 'thread line opened', { taskId: host.chat, node, threadId: t.id });
    // The thread on show above this chat (TopThread) steps to it there; any other opens its Threads.
    if (node === host.chat) { askThreadFocus(node, t.id); if (!topShows(node, t.id)) host.showOwn(); return; }
    openThread(node, t.id);
  }, [host, openThread]);
}

/**
 * The mark in front of the title: one round stroke from the message straight down, round at the
 * bottom, then right to the thread, ending in an arrowhead pointing right; no corner anywhere (2026-11-20, the user:
 * "not this stiff 90 degrees: a perfect curve with an arrow", then "not this kind of like bit curved
 * from 90", drawing a round U that ends in an arrow; 2026-11-21 its variant B, drawn inside the 12x12 box so
 * neither client clips it). Drawn in the text's own color and weight, so
 * both themes read it. The phone draws the same path (TimelineRowBuilder.replyArc).
 */
function ReplyArc() {
  return (
    <svg className="msg-reply-thread-arrow" data-testid="msg-reply-thread-arc" viewBox="0 0 12 12" width="1em" height="1em" aria-hidden="true" focusable="false">
      <path d="M2.4 1.2 C2 6.2 2.9 9.7 6 9.8 C7.3 9.9 8.5 9.8 10 9.7" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
      <path d="M8.4 8.1 L10.1 9.7 L8.4 11.2" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/**
 * A reply that names its tasks and no thread: the thread line's own arrow, then the tasks, shown
 * as they are with nothing to open first (2026-11-23, the user: "use the same small arrow" the
 * threads use, then "why collapse it again? ... just show the little arrow and then show it").
 */
export function AboutLine({ ids }: { ids: readonly string[] }) {
  if (!ids.length) return null;
  return (
    <div className="msg-reply-thread is-answer" data-testid="msg-about" data-ids={ids.join(',')}>
      <ReplyArc />
      {ids.map((id, i) => <TaskPart key={id} id={id} first={i === 0} />)}
    </div>
  );
}

function TaskPart({ id, first = false }: { id: string; first?: boolean }) {
  const title = useTaskTitle(id);
  const openTask = useOpenTask();
  return (
    <>
      {!first && <span className="msg-reply-thread-sep" aria-hidden="true">{'·'}</span>}
      <button type="button" className="msg-reply-thread-task" data-testid="msg-reply-thread-task" data-task-id={id} {...STAY_LIVE}
        onClick={(e) => { e.stopPropagation(); openTask(id); }}>{title ?? id}</button>
    </>
  );
}

export function ReplyThreadLine({ thread, side, tasks }: {
  thread: ReplyThread;
  /** Under his message (right) or under the answer (left). */
  side: 'user' | 'answer';
  /** The answer's tasks (its About), the chat's own left out. */
  tasks?: readonly string[];
}) {
  const hostThreads = useContext(ReplyThreadsContext);
  const live = !thread.node ? hostThreads?.find((x) => x.id === thread.id) : undefined;
  const title = (live && !live.movedTo ? live.title : undefined) ?? thread.title ?? 'A thread';
  return (
    <div className={`msg-reply-thread is-${side}`} data-testid="msg-reply-thread" data-thread-id={thread.id} data-side={side}>
      <ThreadOpenLink thread={thread} title={title} />
      {tasks?.map((id) => <TaskPart key={id} id={id} />)}
    </div>
  );
}

/**
 * The arrow and a thread's title, which opens that thread (useOpenReplyThread): the one link to a
 * thread from a chat, under a message (ReplyThreadLine) and on the filed line under his message
 * (hidden-card-lines.tsx). A thread no longer kept reads disabled, never a dead click; in a view
 * with no host (no Threads to open) the title is plain text. `bare` is the same link inside running
 * text: no arrow, the words are the thread's id as a card line of a reply's hidden text wrote it
 * (the fold keeps that text as written; `thread` is where the id leads now).
 */
export function ThreadOpenLink({ thread, title, testId = 'msg-reply-thread-open', bare, attr }: {
  thread: ReplyThread; title: string; testId?: string; bare?: boolean;
  /** The attribute of the card line the id came from (thread or merge). */
  attr?: string;
}) {
  const host = useContext(ReplyThreadContext);
  const open = useOpenReplyThread();
  const arc = bare ? null : <ReplyArc />;
  const dataBare = bare ? { 'data-bare': 'true', 'data-thread-id': title, 'data-attr': attr } : {};
  if (!host) return <span className="msg-reply-thread-link" data-testid={testId} data-plain="true" {...dataBare}>{arc}<span className="msg-reply-thread-title">{title}</span></span>;
  const opens = !thread.gone;
  return (
    <button
      type="button"
      className="msg-reply-thread-link"
      data-testid={testId}
      disabled={!opens}
      title={opens ? (bare ? 'Open this thread' : `Open the thread \u201c${title}\u201d`) : 'This thread is no longer kept'}
      onClick={(e) => { e.stopPropagation(); open(thread); }}
      {...dataBare}
      {...STAY_LIVE}
    >
      {arc}
      <span className="msg-reply-thread-title">{title}</span>
    </button>
  );
}
