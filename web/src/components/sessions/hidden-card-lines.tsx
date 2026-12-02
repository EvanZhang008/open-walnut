/**
 * The body of the "Hidden by Walnut" fold under a reply (SessionMessage HiddenLinesFold): the lines
 * exactly as the session wrote them, in the fold's own quiet pre-wrap text. Only the thread id of a
 * card line (thread="..." and merge="...") is a link, which opens that thread the way the thread
 * line under a message does (ThreadOpenLink bare, reply-thread-line.tsx). With the same switch his message
 * he only typed in the chat says where Walnut filed it (FiledThreadLine, under his bubble). The model
 * is hidden-card-lines-model.ts; tests/web/hidden-card-lines-guard.test.ts fails when a reader of the
 * hidden text draws it another way.
 */
import { useContext, useMemo } from 'react';
import { ThreadIdMark } from '@/components/org/ThreadIdMark';
import { ReplyThreadContext, ReplyThreadsContext, ThreadOpenLink, useOpenReplyThread } from './reply-thread-line';
import { useShowHiddenLines } from '@/hooks/useShowHiddenLines';
import { FILED_WORDS, filedRow, hiddenPieces, threadNow } from './hidden-card-lines-model';

export function HiddenCardLines({ text }: { text: string }) {
  const threads = useContext(ReplyThreadsContext);
  const pieces = useMemo(() => hiddenPieces(text), [text]);
  return (
    <div className="chat-hidden-lines" data-testid="hidden-lines-text" data-find-skip="">
      {pieces.map((p, i) => (p.kind === 'text'
        ? p.text
        : <ThreadOpenLink key={i} bare thread={threadNow(p.id, threads).thread} title={p.id} attr={p.attr} testId="hidden-card-id" />))}
    </div>
  );
}

/**
 * Under his message, with the developer switch on: where Walnut filed words he only typed in the
 * chat ("New thread" or "Filed under", then the thread, which opens, and its id), in the look of
 * the thread line a message sent on a thread has (ReplyThreadLine). Nothing with the switch off.
 */
export function FiledThreadLine({ hints, sentAt }: { hints: Parameters<typeof filedRow>[0]; sentAt?: string }) {
  const on = useShowHiddenLines();
  const host = useContext(ReplyThreadContext);
  const threads = useContext(ReplyThreadsContext);
  const openReply = useOpenReplyThread();
  const row = useMemo(() => (on ? filedRow(hints, threads, sentAt) : null), [on, hints, threads, sentAt]);
  if (!row) return null;
  return (
    <div className="msg-reply-thread is-user msg-filed-thread" data-testid="msg-filed-thread" data-card-thread={row.thread.id} data-how={row.how} data-gone={row.thread.gone ? 'true' : undefined}>
      <span className="msg-filed-how">{`${FILED_WORDS[row.how]} `}</span>
      <ThreadOpenLink thread={row.thread} title={row.title} testId="msg-filed-thread-open" />
      {row.titled && <ThreadIdMark id={row.thread.id} open={host ? () => openReply(row.thread) : undefined} gone={row.thread.gone} lead always />}
    </div>
  );
}
