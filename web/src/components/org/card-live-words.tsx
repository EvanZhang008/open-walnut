/**
 * The parts of a card row that differ while its answer is still written (threads_card_stream,
 * card-live-thread.ts): the row is the stored row, drawn by the stored row's own component; only
 *  - its words, read from the stream here alone (useLiveWords), so a delta redraws this text and never
 *    the card or a sibling row (StreamWords);
 *  - its time line's word, "Writing" while its end line has not come (LiveWhen);
 *  - a control of the answer not stored yet, which keeps its room hidden and inert (LiveRoom): out of
 *    the tab order, unread, not clickable, and never a sticky row's key (org-threads.css reads
 *    `.org-thread-ack-all` only).
 * Guard: tests/web/card-stream-one-slot-guard.test.ts.
 */
import type { ReactNode } from 'react';
import type { OrgThread } from '@/api/org-threads';
import { useCardStreamSession, useLiveWords } from './card-stream';
import { isLiveText } from './card-live-thread';
import { ThreadReplyDescription } from './thread-reply-card';
import { threadAnswerSource } from './thread-text-source';

type Source = Parameters<typeof ThreadReplyDescription>[0]['source'];

/** A row's words: the stored text, or the live words where the row's answer is the one being written. */
export function RowWords({ t, text, source }: { t: OrgThread; text: string; source: Source }) {
  return isLiveText(text) ? <StreamWords t={t} /> : <ThreadReplyDescription text={text} source={source} />;
}

function StreamWords({ t }: { t: OrgThread }) {
  const live = useLiveWords(t);
  const sid = useCardStreamSession();
  const words = live?.words ?? '';
  return (
    <div className="org-thread-live" data-testid="org-thread-live" {...(live?.writing ? { 'data-writing': '' } : {})}>
      <ThreadReplyDescription text={words} source={threadAnswerSource({ text: words, at: '', ...(sid ? { sid } : {}) })} />
    </div>
  );
}

/** A row's time line: "Writing" while its answer is written (`live`), else its own words. */
export function LiveWhen({ t, live, children }: { t: OrgThread; live: boolean; children: ReactNode }) {
  return live ? <LiveWriting t={t}>{children}</LiveWriting> : <>{children}</>;
}

function LiveWriting({ t, children }: { t: OrgThread; children: ReactNode }) {
  const writing = !!useLiveWords(t)?.writing;
  return writing ? <span className="session-working-label" data-testid="org-thread-live-writing">Writing</span> : <>{children}</>;
}

/**
 * The room of a control the stored answer brings: the same button (`primary`, an entry's `ack` key, the
 * card's "Acknowledge n replies" `all`, whose row keeps the room that key gives it: org-threads.css),
 * hidden and inert.
 */
export function LiveRoom({ primary = false, ack = false, all = false, children }: { primary?: boolean; ack?: boolean; all?: boolean; children: ReactNode }) {
  return <button type="button" className={`btn btn-sm${primary ? ' btn-primary' : ''}${ack ? ' org-thread-entry-ack' : ''}${all ? ' org-thread-ack-all-room' : ''}`} disabled tabIndex={-1} aria-hidden="true" data-live-room="" style={{ visibility: 'hidden' }}>{children}</button>;
}
