/**
 * The duplicate-check record at the end of a node's Threads (experiment threads_dup_record;
 * 2026-11-29, the user saw two cards on one matter and asked why they were not merged: he wants to
 * see which two cards were judged one matter, who judged, what was done, and why two stayed two).
 *
 *   the line   one quiet fold under the last card, "Duplicate checks · N" (N pairs judged here in the
 *              last 7 days, the whole window): a record, not news, so no card, badge or colour.
 *              Nothing while the thread check is off, or it judged no pair here, or the switch is off
 *              (then nothing is read)
 *   opened     a muted line saying the window, then one row a pair, newest first (thread-dup-row.ts):
 *              both cards by title, each on its own line (a finger's height on a phone), opening that
 *              thread where the view opens a thread (thread-focus.ts; a card kept elsewhere opens
 *              there, open-thread.ts), a card not open saying so after its title; what Walnut's check
 *              read and why, what flagged it; what came of it, the state first, and when. The read asks
 *              for all the store keeps (DUP_READ_LIMIT); an answer still cut says so after the rows,
 *              and so does one short of pairs of the window the store's cap dropped (`dropped`).
 *
 * Read when it mounts, when the list's threads change, when the fold opens, and every minute while it
 * is open, never more than once a minute but for the opening's read (dupReadDelay;
 * GET /api/v1/tasks/:id/threads/duplicates, api/thread-duplicates.ts). A failed read shows nothing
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
import { cardCue, cardFrom, cardTarget, cardTitle, cutLine, droppedLine, dupRecordLine, judgedLine, outcomeLine, windowLine } from './thread-dup-row';
import '@/styles/thread-dup-record.css';
import { STAY_LIVE } from '@/utils/stay-live';

/** At most one read a minute while the list's threads keep changing, and while the record is open. */
export const DUP_READ_GAP_MS = 60_000;
/** Opening the fold reads at once, unless a read ran this moment (a quick close and open). */
export const DUP_OPEN_GAP_MS = 5_000;
/** The most the route gives (the store keeps at most this many a node: thread-audit-store.ts JUDGED_MAX). */
export const DUP_READ_LIMIT = 300;

/**
 * How long until the next read: none yet reads now; else the gap since the last one, a minute, or
 * DUP_OPEN_GAP_MS for the read the opening of the fold asks. Pure.
 */
export function dupReadDelay(lastAt: number | null, now: number, opening: boolean): number {
  if (lastAt === null) return 0;
  return Math.max(0, lastAt + (opening ? DUP_OPEN_GAP_MS : DUP_READ_GAP_MS) - now);
}

/** What the reader remembers between its runs: the fold's last state and whether the opening's read is still owed. */
export interface DupReadState { wasOpen: boolean; owed: boolean }

/**
 * One run of the reader (on mount, a change of the list, the fold, the minute's tick): when to read,
 * and what it remembers. The opening's read stays owed until it has run, so a change of the list in
 * its short wait asks again with the opening's gap, never the minute's (a review on 2026-11-29: it
 * slipped to the minute); closing the fold lets it go. Pure.
 */
export function planDupRead(state: DupReadState, open: boolean, lastAt: number | null, now: number): { delay: number; state: DupReadState } {
  const owed = open && (state.owed || !state.wasOpen);
  return { delay: dupReadDelay(lastAt, now, owed), state: { wasOpen: open, owed } };
}

interface DupRead { node: string; rows: DupRecordRow[]; total: number; dropped: boolean }

/**
 * The node's judged pairs: read on mount, when `version` (the list's threads) changes, when the fold
 * opens, and every minute while it is open; never twice within a minute but for the opening's read.
 */
function useDupRows(node: string | undefined, on: boolean, version: string, open: boolean): DupRead | null {
  const [got, setGot] = useState<DupRead | null>(null);
  const last = useRef<{ node: string; at: number } | null>(null);
  const warned = useRef(false);
  const live = useRef(node);
  useEffect(() => { live.current = node; }, [node]);
  // While open, a tick a minute asks the effect below again (a judgment changes no card of the list).
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!open || !on) return;
    const every = window.setInterval(() => setTick((n) => n + 1), DUP_READ_GAP_MS);
    return () => window.clearInterval(every);
  }, [open, on]);
  const plan = useRef<DupReadState>({ wasOpen: open, owed: false });
  useEffect(() => {
    if (!on || !node) { plan.current = { wasOpen: open, owed: false }; return; }
    const lastAt = last.current?.node === node ? last.current.at : null;
    const next = planDupRead(plan.current, open, lastAt, Date.now());
    plan.current = next.state;
    const timer = window.setTimeout(() => {
      plan.current = { ...plan.current, owed: false };
      last.current = { node, at: Date.now() };
      fetchThreadDuplicates(node, DUP_READ_LIMIT).then((r) => {
        // An answer for a node no longer shown is dropped; one for this node lands even after a newer change started a wait.
        if (live.current === node) setGot({ node, rows: r.on ? r.rows : [], total: r.on ? r.total ?? r.rows.length : 0, dropped: r.on && r.dropped === true });
      }).catch((err: unknown) => {
        if (warned.current) return;
        warned.current = true;
        log.warn('org-threads', 'duplicate record read failed', { taskId: node, error: err instanceof Error ? err.message : String(err) });
      });
    }, next.delay);
    return () => window.clearTimeout(timer);
  }, [on, node, version, open, tick]);
  return on && got && got.node === node ? got : null;
}

function CardName({ c, node, onOpen }: { c: DupCard; node: string; onOpen: (c: DupCard) => void }) {
  const from = cardFrom(c, node);
  const title = cardTitle(c);
  const target = cardTarget(c);
  const cue = cardCue(c);
  return (
    <li className="thread-dup-card" data-testid="thread-dup-card" data-card-id={c.id} data-now={c.now}>
      {target
        ? <button type="button" className="btn btn-link wn-title thread-dup-card-link" data-testid="thread-dup-card-link" {...STAY_LIVE} onClick={() => onOpen(c)}>{title}</button>
        : <span className="wn-title thread-dup-card-gone" data-testid="thread-dup-card-text">{title}</span>}
      {cue && <span className="thread-dup-cue" data-testid="thread-dup-card-cue">{cue}</span>}
      {from && <span className="thread-dup-from" data-testid="thread-dup-card-from">{from}</span>}
    </li>
  );
}

export function ThreadDupRecord({ node, name, threads, now }: {
  /** The node's own task; none yet, nothing to read. */
  node: string | undefined;
  /** The node's name, as the outcomes say it (Walnut told <name>; made one card, by <name>). */
  name: string;
  /** The list's threads: a change reads the record again (at most once a minute). */
  threads: readonly OrgThread[] | null;
  now: number;
}) {
  const on = useExperimental('threads_dup_record');
  const [open, setOpen] = usePageView('org', 'threads.showDupRecord', false, isBoolean);
  const version = useMemo(() => (threads ?? []).map((t) => `${t.id}:${t.updatedAt}:${t.closed ? 'c' : ''}`).join('|'), [threads]);
  const read = useDupRows(node, on && threads !== null, version, open);
  const openThread = useOpenThread();
  if (!node || !read?.rows.length) return null;
  const { rows, total } = read;
  const cut = cutLine(rows.length, total);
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
        {dupRecordLine(total)}
      </DisclosureButton>
      {open && (
        <div id={`${node}-dup-record`} className="thread-dup-body">
          <p className="thread-dup-window" data-testid="thread-dup-window">{windowLine()}</p>
          <ol className="thread-dup-rows" data-testid="thread-dup-rows">
            {rows.map((r) => (
              <li key={r.key} className="thread-dup-row" data-testid="thread-dup-row" data-key={r.key} data-verdict={r.verdict} data-how={r.outcome.how} data-code={r.outcome.code}>
                <ul className="thread-dup-cards">
                  {r.cards.map((c, i) => <CardName key={`${c.id}-${i}`} c={c} node={node} onOpen={onOpen} />)}
                </ul>
                <p className="thread-dup-judged" data-testid="thread-dup-judged">{judgedLine(r)}</p>
                {/* The state first, on its own line; the dot and the time never wrap apart. */}
                <p className="thread-dup-outcome" data-testid="thread-dup-outcome">
                  <span className="thread-dup-outcome-words" data-testid="thread-dup-outcome-words">{outcomeLine(r, name)}</span>{' '}
                  <span className="wn-fixed thread-dup-when">{'\u00b7 '}<span data-testid="thread-dup-time">{timeAgo(r.outcome.at, { now })}</span></span>
                </p>
              </li>
            ))}
          </ol>
          {cut && <p className="thread-dup-window" data-testid="thread-dup-cut">{cut}</p>}
          {read.dropped && <p className="thread-dup-window" data-testid="thread-dup-dropped">{droppedLine()}</p>}
        </div>
      )}
    </div>
  );
}
