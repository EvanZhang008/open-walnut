/**
 * The quiet line at the bottom of a session chat that says what waits for its next message
 * (experiment held_notes_visible): notes sent with no reply wanted, a script's no-reply note,
 * Walnut's own notices. They start no turn and ride the next message, so until then no chat showed
 * them (2026-12-10: eight Slack digest notes for a task that waited on the user sat 11 to 22 hours,
 * unseen, one of them a meeting the next morning).
 *
 * Folded it is one line, "3 notes wait for this session's next message"; open, each note's title
 * in full, its sender and when it came. Nothing shows when nothing waits. It reads the list again
 * when the chat's queue or history moves (the same events the queue reads on), on a reconnect and
 * when the window comes back; it has no clock of its own.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { DisclosureButton } from '@/components/controls';
import { useEvent } from '@/hooks/useWebSocket';
import { wsClient } from '@/api/ws';
import { fetchHeldNotes, type HeldNote } from '@/api/held-notes';
import { fullTime, pointInTime } from '@/utils/time';
import { log } from '@/utils/log';
import '@/styles/held-notes-line.css';

/** The events that move a session's queue or history: each may mean a held note rode a message. */
const MOVES = ['session:messages-delivered', 'session:batch-completed', 'session:batch-failed', 'session:delivery-held', 'session:queued-cancelled', 'session:message-queued'] as const;

export function heldNotesWords(n: number): string {
  return `${n === 1 ? '1 note waits' : `${n} notes wait`} for this session's next message`;
}

/** The list for one session, read again on `refreshKey` and on the events above. */
export function useHeldNotes(sessionId: string | null, refreshKey: unknown): HeldNote[] {
  const [notes, setNotes] = useState<HeldNote[]>([]);
  const sidRef = useRef(sessionId);
  sidRef.current = sessionId;
  const read = useCallback(() => {
    const sid = sidRef.current;
    if (!sid) { setNotes([]); return; }
    fetchHeldNotes(sid).then((list) => {
      if (sidRef.current === sid) setNotes(list);
    }).catch((err: unknown) => {
      log.warn('held-notes', 'held notes read failed', { sessionId: sid, error: err instanceof Error ? err.message : String(err) });
    });
  }, []);
  useEffect(() => { setNotes([]); read(); }, [sessionId, read]);
  useEffect(() => { read(); }, [refreshKey, read]);
  useEffect(() => {
    const onMove = (data: unknown) => {
      const sid = (data as { sessionId?: string } | null)?.sessionId;
      if (!sid || sid === sidRef.current) read();
    };
    for (const name of MOVES) wsClient.onEvent(name, onMove);
    return () => { for (const name of MOVES) wsClient.offEvent(name, onMove); };
  }, [read]);
  useEvent('_ws:reconnected', () => read());
  useEffect(() => {
    const back = () => { if (document.visibilityState === 'visible') read(); };
    window.addEventListener('focus', back);
    document.addEventListener('visibilitychange', back);
    return () => { window.removeEventListener('focus', back); document.removeEventListener('visibilitychange', back); };
  }, [read]);
  return notes;
}

export function HeldNotesView({ notes }: { notes: readonly HeldNote[] }) {
  const [open, setOpen] = useState(false);
  if (!notes.length) return null;
  return (
    <div className="thread-queue-note session-msg-held-note held-notes-line" data-testid="held-notes-line">
      <DisclosureButton inline expanded={open} onClick={() => setOpen((v) => !v)} data-testid="held-notes-toggle">
        {heldNotesWords(notes.length)}
      </DisclosureButton>
      {open && (
        <ul className="held-notes-list" data-testid="held-notes-list">
          {notes.map((n, i) => (
            <li key={n.mid ?? `${n.key}#${i}`} className="held-notes-item" title={n.why}>
              <span className="held-notes-title">{n.title}</span>
              <span className="held-notes-meta">{n.from} · <time dateTime={n.at} title={fullTime(n.at)}>{pointInTime(n.at)}</time></span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function HeldNotesLine({ sessionId, refreshKey }: { sessionId: string; refreshKey: unknown }) {
  const notes = useHeldNotes(sessionId, refreshKey);
  return <HeldNotesView notes={notes} />;
}
