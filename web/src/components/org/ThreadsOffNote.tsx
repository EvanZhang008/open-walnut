/**
 * In place of the Threads a node showed, in a Walnut that kept some before Threads became a switch
 * (the experiment `threads`, off unless chosen; 2026-12-16): one row that says they are off, that
 * his are kept, and where to turn them on, until he hides it. A Walnut that never had a thread
 * shows nothing. A row of the side bar it sits in (EmptyState), not a notice card: those are the corner
 * stack's, and this belongs where the Threads tab was.
 */
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { apiGet } from '@/api/client';
import { EmptyState } from '@/components/common/EmptyState';
import { threadsMovesNow, useThreadsOn } from '@/hooks/useExperimental';
import { THREADS_SWITCH_PATH } from '@/components/sessions/session-threads-model';
import { isBoolean, usePageView } from '@/utils/view-memory';

/**
 * How many tasks have threads on disk (GET /api/v1/threads-kept), asked once per time Threads are
 * off: after they were on again it is asked anew, since threads filed meanwhile count.
 */
let keptRead: { moves: number; answer: Promise<number> } | null = null;
function readKept(): Promise<number> {
  const moves = threadsMovesNow();
  if (keptRead?.moves !== moves) {
    const answer = apiGet<{ kept?: number }>('/api/v1/threads-kept', undefined, { priority: 'low' })
      .then((got) => got.kept ?? 0)
      .catch(() => { if (keptRead?.answer === answer) keptRead = null; return 0; });
    keptRead = { moves, answer };
  }
  return keptRead.answer;
}

function useThreadsKept(read: boolean): number {
  const [kept, setKept] = useState(0);
  useEffect(() => {
    if (!read) { setKept(0); return; }
    let live = true;
    void readKept().then((n) => { if (live) setKept(n); });
    return () => { live = false; };
  }, [read]);
  return read ? kept : 0;
}

export function ThreadsOffNote() {
  const on = useThreadsOn();
  const kept = useThreadsKept(!on);
  const [hidden, setHidden] = usePageView('org', 'threads.offNoteHidden', false, isBoolean);
  const navigate = useNavigate();
  if (on || hidden || kept === 0) return null;
  return (
    <EmptyState size="row" testId="threads-off-note" title="Threads are off"
      hint="Your threads are kept. Turn them on in Settings."
      action={{ label: 'Open Settings', onClick: () => navigate(THREADS_SWITCH_PATH) }}
      secondaryAction={{ label: 'Hide', onClick: () => setHidden(true) }} />
  );
}
