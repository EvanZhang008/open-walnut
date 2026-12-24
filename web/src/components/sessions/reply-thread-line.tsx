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
import { createContext, useContext, useRef, useSyncExternalStore, type ComponentType } from 'react';
import type { ReplyThread } from '@open-walnut/reply-thread';
import { useExperimental } from '@/hooks/useExperimental';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { useOpenTask } from '@/hooks/useOpenTask';
import { useTaskTitle } from '@/components/transfer/TransferLinks';
import { askThreadFocus, topShows } from '@/components/org/thread-focus';
import { useOpenThread } from '@/components/org/open-thread';
import { log } from '@/utils/log';
import { openThreadLink } from '@/utils/thread-link-open';
import { sameJson } from '@/utils/same-json';
import type { LiveThread } from './hidden-card-lines-model';
import type { ChatCardReplyFieldProps } from './chat-card-reply-model';
import '@/styles/reply-thread-line.css';
import { ThreadInPlaceContext, type ThreadRefCardProps } from './thread-refs-context';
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
  /** The whole card a reference to another task's thread opens as (org/ThreadRefCard.tsx), given for the same reason. None: no reference cards. */
  refCard?: ComponentType<ThreadRefCardProps>;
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
 * The chat's threads where they are kept (the node's store, useOrgThreads.ts useThreadsSource): read
 * when asked, told when they are written. One object for as long as the chat is the same task's.
 */
export interface ThreadsSource {
  /** The threads as the page draws them now; null: not read yet. */
  get: () => ReadonlyArray<HostThread> | null;
  subscribe: (told: () => void) => () => void;
}

/**
 * The chat's threads (`was` the ids merged into each, `movedTo` the task one moved on to: OrgThread),
 * so a title renamed since the rows came reads new. It carries where they are kept, never the list:
 * the list is a new one at every write of a thread (three at one Acknowledge), and a context whose
 * value was the list drew every leaf that read it at each of them, a long chat's messages among them
 * (each asks which of its threads are drawn as cards). A leaf reads through useThreadsOf.
 */
export const ReplyThreadsContext = createContext<ThreadsSource | null>(null);

const NO_THREADS: ThreadsSource = { get: () => null, subscribe: () => () => {} };
const sameDeps = (a: readonly unknown[], b: readonly unknown[]): boolean => a.length === b.length && a.every((x, i) => Object.is(x, b[i]));

/**
 * One answer about the chat's threads, for a leaf that prints something of them (a thread's title,
 * where an id leads now). `select` is asked again when the threads were written or a value of `deps`
 * changed (what it reads besides the threads), the moments a memo over the list was; the leaf draws
 * again only when the answer changed. An answer is plain data: one that reads the same as JSON is the
 * answer held before, the same object.
 *
 * What a caller keeps to, checked by nothing:
 *  - No lint reads `deps`: a value `select` reads and `deps` leaves out keeps the answer of the last
 *    time it was asked. Name every value it reads besides the threads.
 *  - Answers are compared as JSON (sameJson), where a Set or a Map reads as `{}` whatever it
 *    holds: a change inside one would never draw. Plain values only (a set goes as an array,
 *    chat-cards.tsx useCardThreadIds).
 *  - The answer held is kept in a ref written while rendering. A render React throws away (a
 *    transition) leaves its `deps` there, so the next write of the threads asks once more and may
 *    draw the leaf once more, with the same content: a draw too many, never a wrong one.
 */
export function useThreadsOf<T>(select: (threads: ReadonlyArray<HostThread> | null) => T, deps: readonly unknown[]): T {
  const source = useContext(ReplyThreadsContext) ?? NO_THREADS;
  const asked = useRef<{ source: ThreadsSource; rows: ReadonlyArray<HostThread> | null; deps: readonly unknown[]; answer: T } | null>(null);
  const read = (): T => {
    const rows = source.get();
    const was = asked.current;
    if (was && was.source === source && was.rows === rows && sameDeps(was.deps, deps)) return was.answer;
    const answer = select(rows);
    asked.current = { source, rows, deps, answer: was && sameJson(was.answer, answer) ? was.answer : answer };
    return asked.current.answer;
  };
  return useSyncExternalStore(source.subscribe, read, read);
}

/** Is the line drawn at all (the experiment)? Off: the chat looks as it always did. */
export function useReplyThreadLineOn(): boolean {
  return useExperimental('reply_thread_line');
}

/** Open a thread where it is kept: this chat's own Threads, or the node or task that holds it now. */
export function useOpenReplyThread(): (t: ReplyThread) => void {
  const host = useContext(ReplyThreadContext);
  const openThread = useOpenThread();
  const inPlace = useContext(ThreadInPlaceContext);
  return useLeanCallback((t: ReplyThread) => {
    if (!host) return;
    // The list it was looked for in does not hold it, which is no word on any other task's: the click asks.
    const asks = t.away || t.gone;
    if (asks && !inPlace) { openThreadLink(t.id); return; }
    const node = t.node ?? host.chat;
    log.info('reply-thread', 'thread line opened', { taskId: host.chat, node, threadId: t.id });
    // The thread on show above this chat (TopThread) steps to it there; any other opens its Threads.
    if (node === host.chat && !asks) { askThreadFocus(node, t.id, { open: true }); if (!topShows(node, t.id)) host.showOwn(); return; }
    // threads_ref_cards: a thread of another task opens under this message, never leaving for that task.
    if (inPlace) { inPlace(t.id); return; }
    openThread(node, t.id);
  }, [host, openThread, inPlace]);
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
  // Its title as the chat's threads hold it now; none for a thread held elsewhere or one that moved on.
  const liveTitle = useThreadsOf((threads) => {
    const live = !thread.node ? threads?.find((x) => x.id === thread.id) : undefined;
    return live && !live.movedTo ? live.title : undefined;
  }, [thread.node, thread.id]);
  const title = liveTitle ?? thread.title ?? 'A thread';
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
 * (hidden-card-lines.tsx). One its list no longer names is looked for on every task by the click,
 * which opens it or says no task holds it; in a view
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
  return (
    <button
      type="button"
      className="msg-reply-thread-link"
      data-testid={testId}
      title={bare ? 'Open this thread' : `Open the thread \u201c${title}\u201d`}
      onClick={(e) => { e.stopPropagation(); open(thread); }}
      {...dataBare}
      {...STAY_LIVE}
    >
      {arc}
      <span className="msg-reply-thread-title">{title}</span>
    </button>
  );
}
