/**
 * The body of the "Hidden by Walnut" fold under a reply (SessionMessage HiddenLinesFold): the lines
 * as the session wrote them, except its card lines, which render as the thread line a chat message
 * already has (reply-thread-line.tsx: its arrow, its link, its way of opening a thread), followed by
 * the state in plain words and the thread's id (ThreadIdMark), with the line's other attributes
 * under it. With the same switch his message he only typed in the chat says where Walnut filed it
 * (FiledThreadLine, under his bubble). The model is hidden-card-lines-model.ts; tests/web/hidden-card-lines-guard.test.ts
 * fails when a reader of the hidden text shows a card line raw again.
 */
import { useContext, useMemo } from 'react';
import { ThreadIdMark } from '@/components/org/ThreadIdMark';
import { ReplyThreadContext, ThreadOpenLink } from './reply-thread-line';
import { useShowHiddenLines } from '@/hooks/useShowHiddenLines';
import { FILED_WORDS, cardRow, filedRow, hasCardRow, hiddenPieces, type CardRow } from './hidden-card-lines-model';

export function HiddenCardLines({ text }: { text: string }) {
  const host = useContext(ReplyThreadContext);
  const pieces = useMemo(() => hiddenPieces(text), [text]);
  const threads = host?.threads ?? null;
  return (
    <div className="chat-hidden-lines" data-testid="hidden-lines-text" data-find-skip="">
      {!hasCardRow(pieces) ? text : pieces.map((p, i) => (p.kind === 'text'
        ? <div key={i} className="chat-hidden-run">{p.text}</div>
        : <CardLineRow key={i} row={cardRow(p.card, p.raw, threads)} />))}
    </div>
  );
}

function CardLineRow({ row }: { row: CardRow }) {
  const id = row.thread.id;
  return (
    <div className="chat-hidden-card" data-testid="hidden-card-line" data-card-thread={id} data-kind={row.merged ? 'merge' : 'state'} data-gone={row.thread.gone ? 'true' : undefined} title={row.raw}>
      <div className="chat-hidden-card-head">
        {row.merged && <><ThreadIdMark id={row.merged} always />{' merged into '}</>}
        <ThreadOpenLink thread={row.thread} title={row.title} testId="hidden-card-line-open" />
        {row.state && <span data-testid="hidden-card-line-state">{` \u00b7 ${row.state}`}</span>}
        {row.titled && <ThreadIdMark id={id} lead always />}
      </div>
      {row.extras.map((x) => (
        <div key={x.name} className="chat-hidden-card-extra" data-testid="hidden-card-line-extra" data-name={x.name}>{`${x.name}: ${x.value}`}</div>
      ))}
    </div>
  );
}

/**
 * Under his message, with the developer switch on: where Walnut filed words he only typed in the
 * chat ("New thread" or "Filed under", then the thread, which opens, and its id), in the look of
 * the thread line a message sent on a thread has (ReplyThreadLine). Nothing with the switch off.
 */
export function FiledThreadLine({ hints }: { hints: Parameters<typeof filedRow>[0] }) {
  const on = useShowHiddenLines();
  const host = useContext(ReplyThreadContext);
  const row = useMemo(() => (on ? filedRow(hints, host?.threads ?? null) : null), [on, hints, host?.threads]);
  if (!row) return null;
  return (
    <div className="msg-reply-thread is-user msg-filed-thread" data-testid="msg-filed-thread" data-card-thread={row.thread.id} data-how={row.how} data-gone={row.thread.gone ? 'true' : undefined}>
      <span className="msg-filed-how">{`${FILED_WORDS[row.how]} `}</span>
      <ThreadOpenLink thread={row.thread} title={row.title} testId="msg-filed-thread-open" />
      {row.titled && <ThreadIdMark id={row.thread.id} lead always />}
    </div>
  );
}
