/**
 * The rows of a list's held cards that the list no longer holds (useAckStay.tsx): a thread of a task
 * below leaves a lead's list once his reply on it reached its task (thread-view.ts listedAbove: it no
 * longer waits on him, his reply is no longer on its way, the answers before it read), and nothing
 * lists it again while the task works on his reply. The stay drew it as at his press all the same, so
 * the answer to his reply never reached the card: settleStays saw no row to read news on
 * (2026-12-11: the answer came two minutes later and the card stayed grey "Replied" without it; his
 * Acknowledge of an answer above it was judged on no row and greyed nothing).
 *
 * Each such row is read on its own, as the node lists it (GET /api/v1/tasks/:id/threads/:thread), when
 * it goes missing and again at every change of the node's Threads (a change of a task below is one:
 * core/org/thread-reply.ts noteOwnerChanged), and joins the list's rows for the stay alone: news on it
 * ends the grey, his presses are judged on it, and it leaves with the stay at the timer.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { fetchOrgThread, type OrgThread } from '@/api/org-threads';
import { useEvent } from '@/hooks/useWebSocket';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { marksOnly } from '../../../../src/lib/threads-change';
import type { AckStays } from './ack-stay';

/** The held cards of `m` that `live` no longer holds and that are read on their own: a thread of a task below. Pure. */
export function missingStays(m: AckStays, live: readonly OrgThread[] | null): string[] {
  if (!live || !m.stays.size) return [];
  const have = new Set(live.map((t) => t.id));
  return [...m.stays].filter(([id, s]) => !have.has(id) && !!s.row.owner).map(([id]) => id);
}

/**
 * `live` with each row read for a held card it no longer holds (`read`, by id), only while the card is
 * held. `live` itself with none. A read answered with another thread (a merged id is answered with the
 * thread it went into: org-threads-v1.ts threadNowOf) is no row of that card: it is left out, so the
 * card stays drawn as last read and the thread it went into is drawn once, where the list holds it
 * (2026-12-11 review M2: a duplicate row and key). Pure.
 */
export function withHeldRows(live: OrgThread[] | null, read: ReadonlyMap<string, OrgThread>, m: AckStays): OrgThread[] | null {
  if (!live || !read.size) return live;
  const have = new Set(live.map((t) => t.id));
  const extra = [...read].filter(([id, t]) => t.id === id && m.stays.has(id) && !have.has(id)).map(([, t]) => t);
  return extra.length ? [...live, ...extra] : live;
}

/** The list's rows with its held cards' rows read on their own (above); `node`: the node the list shows. */
export function useStayRows(node: string, live: OrgThread[] | null, m: AckStays): OrgThread[] | null {
  const [read, setRead] = useState<{ node: string; rows: ReadonlyMap<string, OrgThread> }>({ node, rows: new Map() });
  const missing = missingStays(m, live);
  const want = missing.join('\n');
  const seq = useRef(0);
  const readNow = useLeanCallback((ids: readonly string[]): void => {
    if (!ids.length) return;
    const mine = ++seq.current;
    void Promise.all(ids.map(async (id) => [id, await fetchOrgThread(node, id)] as const)).then((got) => {
      // A later read wins; a thread the node holds no more, or answered as another (merged), keeps what was read of it.
      if (mine !== seq.current) return;
      setRead((r) => {
        const rows = new Map(r.node === node ? r.rows : []);
        for (const [id, t] of got) if (t?.id === id) rows.set(id, t);
        return { node, rows };
      });
    });
  }, [node]);
  // Read once when a held card's row goes missing.
  useEffect(() => { if (want) readNow(want.split('\n')); }, [want, readNow]);
  useEvent('org-threads:changed', (data) => {
    if (!want || (data as { taskId?: string } | null)?.taskId !== node || marksOnly(data)) return;
    readNow(want.split('\n'));
  });
  const rows = read.node === node ? read.rows : EMPTY;
  return useMemo(() => withHeldRows(live, rows, m), [live, rows, m]);
}

const EMPTY: ReadonlyMap<string, OrgThread> = new Map();
