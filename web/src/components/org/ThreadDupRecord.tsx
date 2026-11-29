/**
 * The duplicate-check record at the end of a node's Threads (experiment threads_dup_record;
 * 2026-11-29, the user saw two cards on one matter and asked why they were not merged: he wants to
 * see which two cards were judged one matter, who judged, what was done, and why two stayed two).
 *
 *   the line   one quiet fold under the last card, "Duplicate checks · N" (N pairs judged here in the
 *              last 7 days): a record, not news, so no card, badge or colour. Nothing while the thread
 *              check is off, or it judged no pair here, or the switch is off (then nothing is read)
 *   opened     one row a pair, newest first (thread-dup-row.ts): both cards by title, each opening
 *              that thread where the view opens a thread (thread-focus.ts; a card kept elsewhere
 *              opens there, open-thread.ts); what Walnut's check read and why, what nominated it;
 *              what came of it, and when
 *
 * Read when it mounts and again when the list's threads change, at most once a minute
 * (GET /api/v1/tasks/:id/threads/duplicates, api/thread-duplicates.ts). A failed read shows nothing
 * new (the last good rows stay) and logs once. Open or closed is kept (usePageView), closed at first.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { DisclosureButton } from '@/components/controls';
import { useExperimental } from '@/hooks/useExperimental';
import { fetchThreadDuplicates, type DupCard, type DupRecordRow } from '@/api/thread-duplicates';
import type { OrgThread } from '@/api/org-threads';
import { log } from '@/utils/log';
import { timeAgo } from '@/utils/time';
import { isBoolean, usePageView } from '@/utils/view-memory';
import { askThreadFocus } from './thread-focus';
import { useOpenThread } from './open-thread';
import { cardFrom, cardTarget, cardTitle, dupRecordLine, judgedLine, outcomeLine } from './thread-dup-row';
import '@/styles/thread-dup-record.css';

/** At most one read a minute while the list's threads keep changing. */
export const DUP_READ_GAP_MS = 60_000;

/** The node's judged pairs, read on mount and on a change of `version`, at most once a DUP_READ_GAP_MS. */
function useDupRows(node: string | undefined, on: boolean, version: string): DupRecordRow[] | null {
  const [got, setGot] = useState<{ node: string; rows: DupRecordRow[] } | null>(null);
  const last = useRef<{ node: string; at: number } | null>(null);
  const warned = useRef(false);
  const live = useRef(node);
  useEffect(() => { live.current = node; }, [node]);
  useEffect(() => {
    if (!on || !node) return;
    const since = last.current?.node === node ? last.current.at : 0;
    const timer = window.setTimeout(() => {
      last.current = { node, at: Date.now() };
      fetchThreadDuplicates(node).then((r) => {
        // An answer for a node no longer shown is dropped; one for this node lands even after a newer change started a wait.
        if (live.current === node) setGot({ node, rows: r.on ? r.rows : [] });
      }).catch((err: unknown) => {
        if (warned.current) return;
        warned.current = true;
        log.warn('org-threads', 'duplicate record read failed', { taskId: node, error: err instanceof Error ? err.message : String(err) });
      });
    }, Math.max(0, since + DUP_READ_GAP_MS - Date.now()));
    return () => window.clearTimeout(timer);
  }, [on, node, version]);
  return on && got && got.node === node ? got.rows : null;
}

function CardName({ c, node, onOpen }: { c: DupCard; node: string; onOpen: (c: DupCard) => void }) {
  const from = cardFrom(c, node);
  const title = cardTitle(c);
  const target = cardTarget(c);
  return (
    <li className="thread-dup-card" data-testid="thread-dup-card" data-card-id={c.id} data-now={c.now}>
      {target
        ? <button type="button" className="btn btn-link wn-title thread-dup-card-link" data-testid="thread-dup-card-link" onClick={() => onOpen(c)}>{title}</button>
        : <span className="wn-title thread-dup-card-gone" data-testid="thread-dup-card-text">{title}</span>}
      {from && <span className="thread-dup-from" data-testid="thread-dup-card-from">{from}</span>}
    </li>
  );
}

export function ThreadDupRecord({ node, name, threads, now }: {
  /** The node's own task; none yet, nothing to read. */
  node: string | undefined;
  /** The node's name, as its cards say it ("made one card by <name>"). */
  name: string;
  /** The list's threads: a change reads the record again (at most once a minute). */
  threads: readonly OrgThread[] | null;
  now: number;
}) {
  const on = useExperimental('threads_dup_record');
  const [open, setOpen] = usePageView('org', 'threads.showDupRecord', false, isBoolean);
  const version = useMemo(() => (threads ?? []).map((t) => `${t.id}:${t.updatedAt}:${t.closed ? 'c' : ''}`).join('|'), [threads]);
  const rows = useDupRows(node, on && threads !== null, version);
  const openThread = useOpenThread();
  if (!node || !rows?.length) return null;
  const onOpen = (c: DupCard) => {
    const target = cardTarget(c);
    if (!target) return;
    // In this list (the node's own, or a card from below drawn here): brought into view here, its section opened.
    if (threads?.some((t) => t.id === target.id)) askThreadFocus(node, target.id);
    else openThread(target.taskId, target.id);
  };
  return (
    <div className="thread-dup-record" data-testid="thread-dup-record">
      <DisclosureButton expanded={open} className="org-threads-closed-toggle" data-testid="thread-dup-toggle" aria-controls={`${node}-dup-record`} onClick={() => setOpen(!open)}>
        {dupRecordLine(rows.length)}
      </DisclosureButton>
      {open && (
        <ol id={`${node}-dup-record`} className="thread-dup-rows" data-testid="thread-dup-rows">
          {rows.map((r) => (
            <li key={r.key} className="thread-dup-row" data-testid="thread-dup-row" data-key={r.key} data-verdict={r.verdict} data-how={r.outcome.how} data-code={r.outcome.code}>
              <ul className="thread-dup-cards">
                {r.cards.map((c, i) => <CardName key={`${c.id}-${i}`} c={c} node={node} onOpen={onOpen} />)}
              </ul>
              <p className="thread-dup-judged" data-testid="thread-dup-judged">{judgedLine(r)}</p>
              <p className="thread-dup-outcome" data-testid="thread-dup-outcome">
                <span data-testid="thread-dup-outcome-words">{outcomeLine(r, name)}</span>
                {' · '}
                <span className="wn-fixed" data-testid="thread-dup-time">{timeAgo(r.outcome.at, { now })}</span>
              </p>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
