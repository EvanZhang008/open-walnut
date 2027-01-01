/**
 * The parts of a card row that differ while its answer is still written (threads_card_stream,
 * card-live-thread.ts): the row is a typed live row of the card's own models (`live`), drawn by the
 * stored row's own component; only
 *  - its words, read from the stream here alone (useLiveWords) and drawn as the store will write them
 *    (liveWordsOf), so a delta redraws this text and never the card or a sibling row (StreamWords);
 *  - its time line's word, "Writing" while its end line has not come (LiveWhen, which reads only
 *    whether the words are written: useLiveWriting);
 *  - the head's latest line, whose room is kept empty until the stored answer's own (LiveLatestRoom);
 *  - a control of the answer not stored yet, which keeps its room hidden and inert (LiveRoom): out of
 *    the tab order, unread, not clickable, and never a sticky row's key (org-threads.css reads
 *    `.org-thread-ack-all` only).
 * Guard: tests/web/card-stream-one-slot-guard.test.ts.
 */
import { HisOwnWords } from './card-id-words';
import type { ReactNode } from 'react';
import { DecidedOptions, DecidedQuestion, TakenBack } from './decided-parts';
import type { OrgThread } from '@/api/org-threads';
import type { Chose } from '../../../../src/core/org/thread-repick';
import { useCardStreamSession, useLiveWords, useLiveWriting } from './card-stream';
import { liveWordsOf } from './card-live-thread';
import { MESSAGE_KEYS } from './message-keys';
import { ThreadReplyDescription } from './thread-reply-card';
import { threadAnswerSource } from './thread-text-source';
import { useLightCard } from './light-card';

type Source = Parameters<typeof ThreadReplyDescription>[0]['source'];

/** A row's words: the stored text, or the live words where the row is the answer being written (`live`: card-live-thread.ts LiveMark). */
export function RowWords({ t, text, source, live, whole = false, his = false, decided, chose, askOf, over }: { t: OrgThread; text: string; source: Source; live?: boolean; whole?: boolean; his?: boolean; /** The question of a decision: over the words that asked it (request-decided.ts), on the lighter card between them and its choices, as every decision there is drawn. */ decided?: string; /** Its choices, under them, the one he picked marked. */ chose?: Chose; /** That decision's stored message (questionNameOf). */ askOf?: string | undefined; /** Why the agent asks it no more, under it. */ over?: string }) {
  const light = useLightCard();
  // `whole`: an answer he has not read that is only the title, drawn whole (thread-message-rows.ts keepsTitle).
  const words = live ? <StreamWords t={t} /> : <ThreadReplyDescription text={text} title={whole ? null : t.title} source={source} />;
  // `his`: words he wrote (an opener of his), drawn as he wrote them, an id he pasted included.
  // The title over the card is that very question: said there, it is not said again under it. Any other words are drawn, however alike.
  const isTitle = (x: string | undefined): boolean => !!x && x === t.title;
  const asked = decided && !isTitle(decided) && <DecidedQuestion text={decided} />, again = !live && !whole && !!chose && isTitle(text);
  if (decided || chose || over) return <>{!light && asked}{!again && words}{light && asked}{chose && <DecidedOptions of={askOf} chose={chose} />}{over && <TakenBack text={over} />}</>;
  return his ? <HisOwnWords>{words}</HisOwnWords> : words;
}

function StreamWords({ t }: { t: OrgThread }) {
  const live = useLiveWords(t);
  const sid = useCardStreamSession();
  const words = liveWordsOf(live?.words ?? '');
  return (
    <div className="org-thread-live" data-testid="org-thread-live" {...(live?.writing ? { 'data-writing': '' } : {})}>
      <ThreadReplyDescription text={words} title={t.title} source={threadAnswerSource({ text: words, at: '', ...(sid ? { sid } : {}) })} writing />
    </div>
  );
}

/** A row's time line: "Writing" while its answer is written (`live`), else its own words. */
export function LiveWhen({ t, live, children }: { t: OrgThread; live: boolean; children: ReactNode }) {
  return live ? <LiveWriting t={t}>{children}</LiveWriting> : <>{children}</>;
}

function LiveWriting({ t, children }: { t: OrgThread; children: ReactNode }) {
  const writing = useLiveWriting(t);
  return writing ? <span className="session-working-label" data-testid="org-thread-live-writing">Writing</span> : <>{children}</>;
}

/**
 * The room of the head's latest line while the card's answer is on its way (thread-fold.tsx `room`):
 * his filed message takes the old line off and the live head draws none (card-live-thread.ts
 * liveHeadOf), so the stored answer's own line grew the card by one line at the swap (2026-12-11:
 * 21 px). One line of the latest line's own class, kept empty, hidden and unread; only on a head that
 * drew a latest line when the turn began. A head with none gains no line above the box he typed in, and
 * a line its stored answer brings is held undrawn until the room's release (thread-fold.tsx `latestHeld`).
 */
export function LiveLatestRoom() {
  return <span className="org-thread-latest" aria-hidden="true" data-live-room="" style={{ visibility: 'hidden' }}>{'\u00a0'}</span>;
}

/**
 * The room of a control the stored answer brings: the same button (`primary`, an entry's `ack` key, the
 * card's "Acknowledge n replies" `all`, whose row keeps the room that key gives it: org-threads.css),
 * hidden and inert.
 */
export function LiveRoom({ primary = false, ack = false, all = false, children }: { primary?: boolean; ack?: boolean; all?: boolean; children: ReactNode }) {
  return <button type="button" className={`btn btn-sm${primary ? ' btn-primary' : ''}${ack ? ' org-thread-entry-ack' : ''}${all ? ' org-thread-ack-all-room' : ''}`} disabled tabIndex={-1} aria-hidden="true" data-live-room="" style={{ visibility: 'hidden' }}>{children}</button>;
}

/** The room of a decision's Reply before he answered it: the key comes in with nothing beside it moving. */
export const REPLY_ROOM = <span className={`${MESSAGE_KEYS.reply} org-thread-box-reply-key is-room`} data-word="Reply" aria-hidden="true" />;
