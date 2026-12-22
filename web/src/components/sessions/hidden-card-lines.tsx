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
import { ReplyThreadContext, ThreadOpenLink, useOpenReplyThread, useThreadsOf } from './reply-thread-line';
import { useShowHiddenLines } from '@/hooks/useShowHiddenLines';
import type { AsideEntry } from './hidden-asides-model';
import { FILED_WORDS, filedRow, foldWords, hiddenPieces, replyDrawn, tagNameRuns, threadNow } from './hidden-card-lines-model';
import { disclosureIds } from './row-disclosure';
// Used at render time only, as hidden-asides.tsx does: SessionMessage imports this file too.
import { HiddenPartFold } from './SessionMessage';
import { useWrittenReply } from './written-replies';
import '@/styles/hidden-marks.css';

export function HiddenCardLines({ text }: { text: string }) {
  return (
    <div className="chat-hidden-lines" data-testid="hidden-lines-text" data-find-skip="">
      <HiddenPieces text={text} />
    </div>
  );
}

/** Hidden text as the session wrote it; only a card line's thread id is a link. `unbroken`: a tag's name stays on one line. */
function HiddenPieces({ text, unbroken }: { text: string; unbroken?: boolean }) {
  const pieces = useMemo(() => hiddenPieces(text), [text]);
  // Where each card line's id leads now, piece by piece (nothing for words).
  const leads = useThreadsOf((threads) => pieces.map((p) => (p.kind === 'text' ? null : threadNow(p.id, threads, p.line).thread)), [pieces]);
  return (
    <>
      {pieces.map((p, i) => (p.kind === 'text'
        ? (unbroken ? tagNameRuns(p.text).map((r, j) => (r.name ? <span key={`${i}-${j}`} className="chat-hidden-mark-name">{r.text}</span> : r.text)) : p.text)
        : <ThreadOpenLink key={i} bare thread={leads[i]!} title={p.id} attr={p.attr} testId="hidden-card-id" />))}
    </>
  );
}

/**
 * The lines Walnut hid from a reply, drawn where they were written (experiment chat_hidden_parts;
 * 2026-12-05, the user, translated: the hidden things show in the right place, in a special colour,
 * so he can test): one tinted line per item (hiddenItems), in the hidden-mark colour, each as wide
 * as its words. The text is the session's own, a card line's thread id a link, as in the fold.
 * Given `text`, Walnut's own lines in it (card lines, a status block and its wrapper, the tasks line,
 * the turn-end marker: replyDrawn) are the reply's one closed line instead, after its marks
 * (ReplyOwnLines, kept open or closed by its row `at`).
 */
export function HiddenMarks({ text, whole, at }: { text?: string; whole?: readonly AsideEntry[]; at?: string }) {
  const drawn = useMemo(() => (whole ? null : replyDrawn([{ hidden: true, text: text ?? '' }])), [text, whole]);
  if (drawn) {
    return (
      <>
        {drawn.parts.map((p) => (p.kind === 'marks' ? <HiddenMarks key={p.key} whole={p.items} /> : null))}
        <ReplyOwnLines items={drawn.fold} at={at} />
      </>
    );
  }
  const items = whole ?? [];
  if (!items.length) return null;
  return (
    <div className="chat-hidden-marks" data-testid="hidden-marks" data-find-skip="">
      {items.map((item, i) => (typeof item === 'string'
        ? <div key={i} className="chat-hidden-mark" data-testid="hidden-mark"><HiddenPieces text={item} unbroken /></div>
        // A group's heading (the lines the model sees, the ones it does not): plain words above its lines, no box of its own.
        : 'heading' in item ? <p key={i} className="chat-hidden-group" data-testid="hidden-group" data-reach={item.reach}>{item.heading}</p>
        : (
          <div key={i} className="chat-hidden-mark" data-testid="hidden-mark" data-reach={item.reach}>
            <div className="chat-hidden-mark-head" data-testid="hidden-mark-head">
              <span className="chat-hidden-mark-name">{item.name}</span>
              {item.words && <span className="chat-hidden-mark-words">{item.words}</span>}
            </div>
            {item.text && <HiddenPieces text={item.text} unbroken />}
          </div>
        )))}
    </div>
  );
}

/**
 * Everything Walnut hid of its own lines in one reply (replyDrawn's fold), as ONE closed line at the
 * end of the reply's text: it says what it holds, counted by kind (foldWords), and opens in place to
 * its about sentence and then every line as written, in the order written. One per reply: its open
 * state is kept by the reply's id (`at`), so a rerender, the saved twin of a live row and a reload
 * keep it. Nothing when the reply hid none.
 */
export function ReplyOwnLines({ items, at }: { items: readonly string[]; at?: string }) {
  if (!items.length) return null;
  const words = foldWords(items);
  return (
    <div className="chat-hidden-threads" data-testid="hidden-thread-run" data-find-skip="">
      <HiddenPartFold label={`Walnut hid ${words.what}`} about={words.about} items={items} disclosureId={disclosureIds.ownLines(at)} testId="hidden-thread-fold" />
    </div>
  );
}

/**
 * A reply that holds no word for the person, only lines for Walnut (the turn-end marker, with or
 * without a card line), with hidden parts shown: its lines as the session wrote them, at the place
 * the chat otherwise reads "Acknowledged" or draws nothing. Nothing with the experiment off.
 * `text` is the row's own text (the marker is still in it); `hidden` the lines the server took out,
 * which go first once the raw read answered without this reply (a card line stands before the marker).
 */
export function HiddenOnlyReply({ msgId, text, hidden }: { msgId?: string; text?: string; hidden?: string }) {
  const { on, ready, written } = useWrittenReply(msgId);
  if (!on) return null;
  const lines = written ?? [ready ? hidden : '', text].filter((t) => t?.trim()).join('\n');
  return <HiddenMarks text={lines} at={msgId} />;
}

/**
 * Under his message, with the developer switch on: where Walnut filed words he only typed in the
 * chat ("New thread" or "Filed under", then the thread, which opens, and its id), in the look of
 * the thread line a message sent on a thread has (ReplyThreadLine). Nothing with the switch off.
 */
export function FiledThreadLine({ hints, sentAt }: { hints: Parameters<typeof filedRow>[0]; sentAt?: string }) {
  const on = useShowHiddenLines();
  const host = useContext(ReplyThreadContext);
  const openReply = useOpenReplyThread();
  const row = useThreadsOf((threads) => (on ? filedRow(hints, threads, sentAt) : null), [on, hints, sentAt]);
  if (!row) return null;
  return (
    <div className="msg-reply-thread is-user msg-filed-thread" data-testid="msg-filed-thread" data-card-thread={row.thread.id} data-how={row.how} data-gone={row.thread.gone ? 'true' : undefined}>
      <span className="msg-filed-how">{`${FILED_WORDS[row.how]} `}</span>
      <ThreadOpenLink thread={row.thread} title={row.title} testId="msg-filed-thread-open" />
      {row.titled && <ThreadIdMark id={row.thread.id} open={host ? () => openReply(row.thread) : undefined} gone={row.thread.gone} lead always />}
    </div>
  );
}
