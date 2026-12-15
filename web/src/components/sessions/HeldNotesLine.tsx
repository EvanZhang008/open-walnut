/**
 * The quiet line at the bottom of a session chat that says what waits for its next message
 * (experiment held_notes_visible): notes sent with no reply wanted, a script's no-reply note,
 * Walnut's own notices. A note rides the next message or goes on its own once the oldest held for
 * the session waited 15 minutes or 10 wait (core/sessions/hold-limits.ts QUIET_NOTE_BATCH); each
 * says when, once under the list (heldNotesGoesWords, from held-notices.ts heldPartGoesAt). Before, no chat showed them
 * (2026-12-10: eight Slack digest notes for a task that waited on
 * the user sat 11 to 22 hours, unseen, one of them a meeting the next morning).
 *
 * Folded it is one line, "3 held messages"; open, each note's title in full, its sender and when it
 * came, and under them when the first goes on its own. Open or folded is kept per
 * session (usePageViewOf). Its × hides it until a note it has not shown comes (a note leaving
 * never brings it back). Nothing shows when the server confirmed nothing is held; a list that
 * cannot be read says so in one quiet line (with Retry when trying again may help), never nothing
 * and never the last answer. On a replica (the notes are on the leader) that line shows only in
 * the chat of an open session (not archived, its process running or idle), and its × is kept
 * for every chat (usePageView): it says the same in each. Only the head (the count and its ×), or
 * the reason, is a live region, never the list a click opens. The list is kept current by hooks/useHeldNotes.ts. The line and the
 * list share one left edge, the chat's own; titles wrap in full (.wn-title), the sender cuts first
 * as metadata (.wn-meta) and the time never (.wn-fixed).
 */
import { useState } from 'react';
import { DisclosureButton } from '@/components/controls';
import { NoticeClose } from '@/components/common/NoticeClose';
import { UnavailableState } from '@/components/common/EmptyState';
import { requestHeldNotes, useHeldNotes, type HeldNotesView as HeldNotesState } from '@/hooks/useHeldNotes';
import { leaderText } from '@/api/leader-presence';
import type { HeldNote } from '@/api/held-notes';
import { fullTime, lineStart, pointInTime } from '@/utils/time';
import { useSessionStatusOf } from '@/hooks/useSessionStatus';
import { isBoolean, usePageView, usePageViewOf } from '@/utils/view-memory';
import '@/styles/held-notes-line.css';

export const HELD_NOTES_VIEW_ID = 'held-notes-open';
/** The replica's "on your Mac" line was closed on this device. */
export const HELD_NOTES_LEADER_CLOSED_ID = 'held-notes-leader-closed';

export function heldNotesWords(n: number): string {
  return n === 1 ? '1 held message' : `${n} held messages`;
}

/**
 * When the first of them goes on its own, said once under the list ("They go on their own today
 * 7:14 PM, unless this session's next message carries them first."), never the server's sentence
 * for agents (`why`, with its ISO time: 2026-12-12, the proof video on the user's data showed it
 * under every note). Null when none has a time.
 */
export function heldNotesGoesWords(notes: readonly HeldNote[], now = Date.now()): string | null {
  const times = notes.map((n) => (n.goesAt ? Date.parse(n.goesAt) : NaN)).filter((t) => Number.isFinite(t));
  if (!times.length) return null;
  const first = Math.min(...times);
  const many = notes.length > 1;
  const when = first <= now ? 'in a moment' : pointInTime(first, { now });
  return `${many ? 'They go on their own' : 'It goes on its own'} ${when}, unless this session's next message carries ${many ? 'them' : 'it'} first.`;
}

type Unavailable = NonNullable<HeldNotesState['unavailable']>;

/** The line when the list cannot be read now. */
export function heldNotesUnavailableWords(why: Unavailable): string {
  if (why === 'leader') return leaderText('Held messages for this session are on your Mac; open this chat there to see them.');
  if (why === 'unread') return 'Walnut could not read this session\'s held messages from its store; they still wait there.';
  return 'This session\'s held messages could not be read now.';
}

/** What a note is, for the × (its message id, else its key and time). */
const noteId = (n: HeldNote) => n.mid ?? `${n.key}@${n.at}`;

export function HeldNotesView({ sessionId, notes, unavailable = null, onRetry, sessionOpen = false }: {
  sessionId: string; notes: readonly HeldNote[]; unavailable?: HeldNotesState['unavailable']; onRetry?: () => void;
  /** The session is open (not archived, its process running or idle): only then does a replica say where its notes are. */
  sessionOpen?: boolean;
}) {
  const [open, setOpen] = usePageViewOf<boolean>('session', HELD_NOTES_VIEW_ID, sessionId, false, isBoolean);
  const [leaderClosed, setLeaderClosed] = usePageView<boolean>('session', HELD_NOTES_LEADER_CLOSED_ID, false, isBoolean);
  // Closed on what it showed then (each note, or the reason it could not read them): only one it
  // has not shown brings it back; a note that rode away does not.
  const [closed, setClosed] = useState<{ sid: string; ids: ReadonlySet<string> } | null>(null);
  const ids = unavailable ? [`unavailable:${unavailable}`] : notes.map(noteId);
  if (!ids.length) return null;
  // A replica: the notes are on the leader. Only an open session's chat says so, and once closed it
  // stays closed in every chat (usePageView keeps it, as every view choice).
  const leader = unavailable === 'leader';
  if (leader && (!sessionOpen || leaderClosed)) return null;
  const hidden = closed?.sid === sessionId ? closed.ids : null;
  if (!leader && hidden && ids.every((id) => hidden.has(id))) return null;
  const close = leader ? () => setLeaderClosed(true) : () => setClosed({ sid: sessionId, ids: new Set([...(hidden ?? []), ...ids]) });
  if (unavailable) {
    return (
      <div className="thread-queue-note session-msg-held-note held-notes-line" data-testid="held-notes-line" data-unavailable={unavailable}>
        <div className="held-notes-head">
          {/* The shared state's row form (EmptyState.tsx); a quiet live region, never an alert. */}
          <UnavailableState size="row" role="status" className="held-notes-unavailable" title={heldNotesUnavailableWords(unavailable)}
            action={unavailable === 'failed' && onRetry ? { label: 'Retry', onClick: () => onRetry(), testId: 'held-notes-retry' } : undefined} />
          <NoticeClose onClose={close} label={leader ? 'Hide this line in every chat' : 'Hide this line until a new held message comes'} testId="held-notes-close" className="held-notes-close" />
        </div>
      </div>
    );
  }
  const goesWords = open ? heldNotesGoesWords(notes) : null;
  return (
    <div className="thread-queue-note session-msg-held-note held-notes-line" data-testid="held-notes-line">
      {/* The live region is the line's head (its count and its ×), never the list a click opens:
          a polite region reads only what changed, the count. */}
      <div className="held-notes-head" role="status">
        <DisclosureButton expanded={open} onClick={() => setOpen((v) => !v)} data-testid="held-notes-toggle"
          aria-label={`${heldNotesWords(notes.length)}: they wait for this session's next message`}>
          <span data-testid="held-notes-count">{heldNotesWords(notes.length)}</span>
        </DisclosureButton>
        <NoticeClose onClose={close} label="Hide this line until a new held message comes: the messages still wait" testId="held-notes-close" className="held-notes-close" />
      </div>
      {open && (
        <ul className="held-notes-list" data-testid="held-notes-list">
          {notes.map((n, i) => (
            <li key={n.mid ?? `${n.key}#${i}`} className="held-notes-item">
              <span className="held-notes-title wn-title">{n.title}</span>
              <span className="held-notes-meta">
                <span className="wn-meta">{n.from}</span>
                <span className="wn-fixed" aria-hidden="true">·</span>
                <time className="wn-fixed" dateTime={n.at} title={fullTime(n.at)}>{lineStart(pointInTime(n.at))}</time>
              </span>
            </li>
          ))}
        </ul>
      )}
      {goesWords && <p className="held-notes-why" data-testid="held-notes-goes">{goesWords}</p>}
    </div>
  );
}

export function HeldNotesLine({ sessionId }: { sessionId: string }) {
  const { notes, unavailable } = useHeldNotes(sessionId);
  const sessionOpen = useSessionStatusOf(sessionId, (s) => !!s && !s.archived && (s.process_status === 'running' || s.process_status === 'idle'));
  return <HeldNotesView sessionId={sessionId} notes={notes} unavailable={unavailable} sessionOpen={sessionOpen} onRetry={() => requestHeldNotes(sessionId)} />;
}
