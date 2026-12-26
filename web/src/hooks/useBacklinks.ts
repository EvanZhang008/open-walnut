import { useState, useEffect, useRef, useCallback } from 'react';
import { fetchBacklinks } from '@/api/notes-v2';
import type { BacklinkResult } from '@/api/notes-v2';
import { askUntilAnswered, type NotesNoAnswer } from '@/api/notes-index-state';
import { useEvent } from '@/hooks/useWebSocket';

/** Collapse a burst of saves (autosave fires every ~500ms of typing) into one refetch. */
const REFRESH_DEBOUNCE_MS = 1200;

/**
 * Opening a note mounts this hook twice in quick succession: the outgoing panel
 * sees the new path before it unmounts, then the panel remounts once the
 * content has loaded. Both asked the server. A result younger than this is
 * handed to the second caller instead; an in-flight request is shared.
 */
const REUSE_WINDOW_MS = 2000;
interface Shared { at: number; promise: Promise<BacklinkResult[]>; users: number; settled: boolean; request: AbortController }
const recent = new Map<string, Shared>();

/**
 * The backlinks of a note, for a caller that wants them until `signal` aborts. A request whose last
 * caller has gone (another note is open) is cancelled: the page has few requests at a time, and the
 * next note's text needs one (2026-12-26: a few notes opened in a row held them all).
 */
export function loadBacklinks(notePath: string, fresh: boolean, signal: AbortSignal): Promise<BacklinkResult[]> {
  let shared = recent.get(notePath);
  if (fresh || !shared || shared.request.signal.aborted || Date.now() - shared.at >= REUSE_WINDOW_MS) {
    const request = new AbortController();
    const mine: Shared = { at: Date.now(), promise: fetchBacklinks(notePath, { signal: request.signal }), users: 0, settled: false, request };
    shared = mine;
    recent.set(notePath, mine);
    mine.promise.then(() => { mine.settled = true; }, () => {
      mine.settled = true;
      if (recent.get(notePath) === mine) recent.delete(notePath);
    });
  }
  const used = shared;
  used.users += 1;
  signal.addEventListener('abort', () => {
    used.users -= 1;
    // After this turn: a panel that remounts in the same one takes the request over.
    if (used.users === 0 && !used.settled) setTimeout(() => { if (used.users === 0 && !used.settled) used.request.abort(); }, 0);
  }, { once: true });
  return used.promise;
}

export function useBacklinks(notePath: string | null) {
  const [backlinks, setBacklinks] = useState<BacklinkResult[]>([]);
  const [loading, setLoading] = useState(false);
  /** The notes are being indexed, or could not be: said where the links would be, never as "no links". */
  const [noAnswer, setNoAnswer] = useState<NotesNoAnswer | null>(null);
  const [version, setVersion] = useState(0);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Set right before a refresh bumps `version`, consumed by the effect run it
  // causes: only THAT run bypasses the reuse window. A path change on an
  // instance that refreshed earlier is an ordinary open and shares the request.
  const refreshPendingRef = useRef(false);

  useEffect(() => {
    if (!notePath) {
      setBacklinks([]);
      setNoAnswer(null);
      return;
    }

    setLoading(true);
    const ac = new AbortController();
    const land = (links: BacklinkResult[], why: NotesNoAnswer | null) => {
      if (ac.signal.aborted) return;
      setBacklinks(links);
      setNoAnswer(why);
      setLoading(false);
    };

    // A refresh must bypass the reuse window: it exists because the answer changed.
    const fresh = refreshPendingRef.current;
    refreshPendingRef.current = false;
    askUntilAnswered(() => loadBacklinks(notePath, fresh, ac.signal), { signal: ac.signal, onNoAnswer: (why) => land([], why) })
      .then((data) => land(data, null))
      .catch(() => { /* another note, or closed */ });

    return () => ac.abort();
  }, [notePath, version]);

  const scheduleRefresh = useCallback(() => {
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      refreshPendingRef.current = true;
      setVersion((n) => n + 1);
    }, REFRESH_DEBOUNCE_MS);
  }, []);

  useEffect(() => () => { if (timerRef.current) clearTimeout(timerRef.current); }, []);

  /**
   * A note was written ANYWHERE in the vault — which is exactly when this note's
   * inbound links can change (a link added to it, or removed). The list used to
   * be fetched once per `notePath` and then stayed frozen for the whole mount, so
   * a link written in the very next breath never showed up. Debounced, because
   * the editor autosaves every ~500ms of typing and the index reconciles behind
   * that; the refetch is one small indexed query.
   */
  useEvent('notes:updated', () => {
    if (!notePath) return;
    scheduleRefresh();
  });
  // The index is whole again (a build, a merge of notes that shared an id): the links read while it
  // was not are those of the middle of it.
  useEvent('notes:index-ready', () => {
    if (!notePath) return;
    scheduleRefresh();
  });

  return { backlinks, loading, noAnswer };
}
