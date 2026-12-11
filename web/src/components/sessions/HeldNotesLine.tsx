/**
 * The quiet line at the bottom of a session chat that says what waits for its next message
 * (experiment held_notes_visible): notes sent with no reply wanted, a script's no-reply note,
 * Walnut's own notices. They start no turn and ride the next message, so until then no chat showed
 * them (2026-12-10: eight Slack digest notes for a task that waited on the user sat 11 to 22 hours,
 * unseen, one of them a meeting the next morning).
 *
 * Folded it is one line, "3 notes wait for this session's next message"; open, each note's title
 * in full, its sender and when it came (and why it waits, when that is more than the next message).
 * Open or folded is kept per session (usePageViewOf). Its × hides it until another note comes.
 * Nothing shows when nothing waits. The list is kept current by hooks/useHeldNotes.ts.
 */
import { DisclosureButton } from '@/components/controls';
import { NoticeClose } from '@/components/common/NoticeClose';
import { useHeldNotes } from '@/hooks/useHeldNotes';
import type { HeldNote } from '@/api/held-notes';
import { fullTime, pointInTime } from '@/utils/time';
import { isBoolean, usePageViewOf } from '@/utils/view-memory';
import { useLineClose } from '@/utils/notice-dismiss';
import '@/styles/held-notes-line.css';

export const HELD_NOTES_VIEW_ID = 'held-notes-open';

export function heldNotesWords(n: number): string {
  return `${n === 1 ? '1 note waits' : `${n} notes wait`} for this session's next message`;
}

export function HeldNotesView({ sessionId, notes }: { sessionId: string; notes: readonly HeldNote[] }) {
  const [open, setOpen] = usePageViewOf<boolean>('session', HELD_NOTES_VIEW_ID, sessionId, false, isBoolean);
  // Closed, it stays hidden while the same notes wait; a new one shows it again.
  const closed = useLineClose(notes.length ? `${notes.length}|${notes[notes.length - 1].at}|${notes[notes.length - 1].key}` : null);
  if (!notes.length || !closed.shown) return null;
  return (
    <div className="thread-queue-note session-msg-held-note held-notes-line" role="status" data-testid="held-notes-line">
      <DisclosureButton inline expanded={open} onClick={() => setOpen((v) => !v)} data-testid="held-notes-toggle">
        {heldNotesWords(notes.length)}
      </DisclosureButton>
      <NoticeClose onClose={closed.close} label="Hide this line until another note comes: the notes still wait" testId="held-notes-close" className="queue-note-close" />
      {open && (
        <ul className="held-notes-list" data-testid="held-notes-list">
          {notes.map((n, i) => (
            <li key={n.mid ?? `${n.key}#${i}`} className="held-notes-item">
              <span className="held-notes-title">{n.title}</span>
              <span className="held-notes-meta">{n.from} · <time dateTime={n.at} title={fullTime(n.at)}>{pointInTime(n.at)}</time></span>
              {n.why && <span className="held-notes-meta">{n.why}</span>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function HeldNotesLine({ sessionId }: { sessionId: string }) {
  const notes = useHeldNotes(sessionId);
  return <HeldNotesView sessionId={sessionId} notes={notes} />;
}
