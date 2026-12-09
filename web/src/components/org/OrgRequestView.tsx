/**
 * The new Threads screen (experiment threads_request_view; the design he approved on 2026-12-08,
 * "the recommended one"). Two views of the node's threads, read from the stored requests and replies
 * (threads_requests):
 *
 *   List         his requests in their status groups (Needs you, For your information, In progress,
 *                Done folded), each under its thread's header; a thread stands in every group one
 *                of its requests is in, and says how many stand elsewhere.
 *   Thread page  one thread whole, in order: every request with its status, its cards, and the
 *                cards he has read folded behind one line. Its title on the list opens it.
 *
 * Every press greys its card in place for the page's one stay (useRequestStay.ts); nothing animates
 * away. Room is left for what comes next (the sub-thread tree and the search box): neither is here.
 */
import { useEffect, useMemo, useRef, type ReactNode } from 'react';
import type { Task } from '@open-walnut/core';
import { useMinuteNow } from '@/utils/minute-clock';
import { useExperimentalFlags } from '@/hooks/useExperimental';
import { cardView, replyIsCardIn, sharedAnswers, watchedNow } from '@open-walnut/thread-view';
import type { OrgThread, OrgThreadPatch } from '@/api/org-threads';
import { usePageViewOf } from '@/utils/view-memory';
import { resolveTaskSessionId } from '@/utils/session-status';
import { LoadingState } from '@/components/common/EmptyState';
import type { OrgThreadsState } from './useOrgThreads';
import type { OnFollowUp } from './thread-card-answer';
import { ThreadTools } from './thread-card-answer';
import { SnoozedUntil } from './OrgThreadSnooze';
import { focusOnwardFrom } from './useAckStay';
import { useRequestStay } from './useRequestStay';
import { entriesOf, groupCounts, pageThread, pressBoxes, requestGroups, snoozedThreads, REQUEST_GROUPS, REQUEST_GROUP_LABEL, REQUEST_VIEW_PAGE, type LegacyEntry, type RequestEntry, type RequestGroups } from './request-view-model';
import { DisclosureButton } from '@/components/controls';
import { RequestBlock, ThreadHeader, ThreadWriteFailure, type RequestActs } from './request-view-cards';
import { pageCounts } from './request-view-watching';
import { useFocusedThread } from './thread-focus';
import '@/styles/notice-card.css';
import '@/styles/org-requests.css';

const PAGE = REQUEST_VIEW_PAGE;
const isText = (v: unknown): v is string => typeof v === 'string';
const isFlag = (v: unknown): v is boolean => typeof v === 'boolean';

/** Where the focus goes on after a press (useAckStay.tsx focusOnwardFrom): the next key he can press, never a greyed one. */
const ONWARD = {
  keys: '[data-testid=org-request-ack], [data-testid=org-answer-option]',
  list: '[data-testid=org-requests]',
  cards: '[data-testid=org-request-card], [data-testid=org-request-decision]',
  head: '[data-testid=org-request-ack], [data-testid=org-answer-option], [data-testid=org-request-reply-key]',
};

export interface OrgRequestViewProps {
  name: string;
  owner?: Task;
  state: OrgThreadsState;
  onFollowUp: OnFollowUp;
  now?: number;
  /** Threads only: his messages not filed yet, drawn first (ThreadsOnlyView's own rows). */
  pending?: ReactNode;
  /** Watching, drawn by the list (OrgThreads, as the cards' Watching): `onOpen` opens a thread's page. */
  watching?: (onOpen: (id: string) => void) => ReactNode;
}

export function OrgRequestView({ name, owner, state, onFollowUp, now: nowGiven, pending, watching }: OrgRequestViewProps) {
  const all = state.threads;
  const ownNow = useMinuteNow(nowGiven === undefined && !!all?.length);
  const now = nowGiven ?? ownNow;
  const node = owner?.id ?? name;
  const stay = useRequestStay();
  // The thread page he has open, and whether Done and Snoozed are unfolded: one key each, per node (view-memory.ts usePageViewOf).
  const [threadId, setThreadId] = usePageViewOf(PAGE, 'thread', node, '', isText);
  const [doneUnfolded, setDoneUnfolded] = usePageViewOf(PAGE, 'done', node, false, isFlag);
  const [snoozedUnfolded, setSnoozedUnfolded] = usePageViewOf(PAGE, 'snoozed', node, false, isFlag);
  const groups = useMemo(() => requestGroups(all ?? [], now, stay.placed, stay.order), [all, now, stay.placed, stay.order]);
  const counts = groupCounts(groups);
  const snoozed = useMemo(() => snoozedThreads(all ?? [], now), [all, now]);

  // What the server's card holds now (thread-view.ts cardView): an Acknowledge names only those entries.
  const replyCard = replyIsCardIn(useExperimentalFlags());
  const shared = useMemo(() => sharedAnswers(all ?? []), [all]);
  const entriesFor = useMemo(() => {
    const memo = new WeakMap<OrgThread, readonly LegacyEntry[] | undefined>();
    return (t: OrgThread) => {
      if (!memo.has(t)) memo.set(t, replyCard ? cardView(t, shared, { reply: true }).entries ?? [] : undefined);
      return memo.get(t);
    };
  }, [shared, replyCard]);
  const rootRef = useRef<HTMLDivElement>(null);
  // Each control writes through the one way a card's control writes (useLeaveCard.ts, request-view-cards.tsx); the page greys it.
  const acts = useMemo<RequestActs>(() => ({
    state, onFollowUp, canSend: !!onFollowUp, entries: entriesFor, node, chatSid: owner ? resolveTaskSessionId(owner) : null,
    press: (e, names, word) => stay.press(groups, e.key, names, word, now),
    undoOf: (e, names, patch) => undoOfPress(state, e, names, patch, stay.release),
    focusOn: (key, cardName) => {
      const root = rootRef.current;
      const request = root?.querySelector<HTMLElement>(`[data-testid=org-request][data-key="${CSS.escape(key)}"]`);
      const card = cardName ? request?.querySelector<HTMLElement>(`[data-name="${CSS.escape(cardName)}"]`) : request;
      if (card) focusOnwardFrom(card, card, ONWARD);
    },
  }), [onFollowUp, state, stay, groups, entriesFor, node, owner, now]);

  const open = threadId && all ? pageThread(all, threadId) : undefined;
  // The page's title takes the focus when he opens it, and Back gives it to that thread's title in the list
  // (never on a load that only restores the page he had open).
  const back = useRef<string | null>(null);
  const moved = useRef(false);
  const go = (id: string) => { moved.current = true; setThreadId(id); };
  useEffect(() => {
    const root = rootRef.current;
    const his = moved.current;
    moved.current = false;
    if (open) { if (his) root?.querySelector<HTMLElement>('[data-testid=org-request-page-title]')?.focus({ preventScroll: true }); back.current = open.id; return; }
    const was = back.current;
    back.current = null;
    if (was && his) root?.querySelector<HTMLElement>(`[data-testid=org-request-thread][data-thread-id="${CSS.escape(was)}"] [data-testid=org-request-thread-open]`)?.focus({ preventScroll: true });
  }, [open?.id]);
  // A chat message's thread line asked for one of these (thread-focus.ts askThreadFocus): its page opens,
  // its head brought into view (the head carries its id) and the page marked a moment.
  const focused = useFocusedThread(owner?.id, all, rootRef, (t) => go(t.id));
  if (all === null) return <div className="org-requests" data-testid="org-requests">{state.error ? <p className="org-thread-error">{state.error}</p> : <LoadingState size="section" title="Loading threads…" />}</div>;
  if (open) {
    const entries = entriesOf(open);
    const tno = (open as typeof open & { tno?: number }).tno;
    const isSnoozed = !!open.snoozed && !open.closed && Date.parse(open.snoozed.until) > now;
    return (
      <div ref={rootRef} className="org-requests is-page" data-testid="org-requests" data-view="thread" data-thread-id={open.id} data-focused={focused === open.id ? 'true' : undefined}>
        <header className="org-request-page-head" data-thread-id={open.id}>
          <button type="button" className="btn btn-link org-request-link" data-testid="org-request-back" onClick={() => go('')}>{'←'} All threads</button>
          <h3 className="org-request-page-title" data-testid="org-request-page-title" tabIndex={-1}>{tno ? `T${tno} ` : ''}{open.title}</h3>
          <p className="org-request-page-counts" data-testid="org-request-page-counts">{pageCounts(entries)}</p>
          {isSnoozed && open.snoozed && <SnoozedUntil until={open.snoozed.until} now={now} />}
          <div className="org-request-page-tools">
            {open.closed
              ? <button type="button" className="btn btn-sm" data-testid="org-thread-reopen" onClick={() => void state.update(open.id, { reopen: true })}>Reopen</button>
              : <ThreadTools t={open} snoozed={isSnoozed} state={state} watched={watchedNow(open)} />}
          </div>
          <ThreadWriteFailure t={open} state={state} />
        </header>
        {entries.map((e) => <RequestBlock key={e.key} e={e} name={name} now={now} stay={stay} acts={acts} owner={owner} page />)}
        {!entries.length && <p className="org-request-note">Nothing in this thread yet.</p>}
      </div>
    );
  }
  const empty = REQUEST_GROUPS.every((g) => !groups[g].length) && !pending && !snoozed.length;
  return (
    <div ref={rootRef} className="org-requests" data-testid="org-requests" data-view="list" {...(stay.until ? { 'data-stay-until': String(stay.until) } : {})}>
      {state.error && <p className="org-thread-error" data-testid="org-threads-error">{state.error}</p>}
      {/* Watching first, as on the cards; each watched thread stands in its own groups below too. */}
      {watching?.(go)}
      {pending && <section className="org-request-group is-pending" data-testid="org-request-pending"><ul className="org-request-threads">{pending}</ul></section>}
      {empty && <p className="org-request-note" data-testid="org-requests-empty">No requests yet. What you ask {name} shows here.</p>}
      {REQUEST_GROUPS.map((g) => groups[g].length > 0 && (
        <section key={g} className={`org-request-group is-${g}`} data-testid="org-request-group" data-group={g}>
          <h4 className="org-request-group-head">
            {g === 'done'
              ? <DisclosureButton expanded={doneUnfolded} data-testid="org-request-done-toggle" trailing={<span className="org-request-count">{countWords(counts[g])}</span>} onClick={() => setDoneUnfolded((v) => !v)}>{REQUEST_GROUP_LABEL[g]}</DisclosureButton>
              : <>{g === 'needs' && counts.needs > 0 && <span className="org-request-dot" data-tone="error" aria-hidden="true"><span className="wn-dot" /></span>}{REQUEST_GROUP_LABEL[g]} <span className="org-request-count" data-testid="org-request-count">{countWords(counts[g])}</span></>}
          </h4>
          {(g !== 'done' || doneUnfolded) && <GroupThreads groups={groups} g={g} name={name} now={now} stay={stay} acts={acts} owner={owner} onOpen={go} />}
        </section>
      ))}
      {snoozed.length > 0 && (
        <section className="org-request-group is-snoozed" data-testid="org-request-group" data-group="snoozed">
          <h4 className="org-request-group-head">
            <DisclosureButton expanded={snoozedUnfolded} data-testid="org-request-snoozed-toggle" trailing={<span className="org-request-count">{snoozed.length} {snoozed.length === 1 ? 'thread' : 'threads'}</span>} onClick={() => setSnoozedUnfolded((v) => !v)}>Snoozed</DisclosureButton>
          </h4>
          {snoozedUnfolded && (
            <ul className="org-request-threads">
              {snoozed.map((t) => (
                <li key={t.id} className="org-request-thread" data-testid="org-request-thread" data-thread-id={t.id} data-snoozed="true">
                  <ThreadHeader t={t} elsewhere={0} onOpen={() => go(t.id)} state={state} />
                  <SnoozedUntil until={t.snoozed!.until} now={now} />
                  <div className="ask-card-answer org-request-keys"><ThreadTools t={t} snoozed state={state} watched={watchedNow(t)} /></div>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
    </div>
  );
}

/**
 * His Undo of the Acknowledge that greyed `names` of request `e`: the server's record of that press
 * (OrgThread.ackUndo, the boxes it named: threads-store.ts pressBoxesOf), taken back as main's Undo
 * does (`unack`); once it went, the grey comes off (`release`). None while no record is in reach.
 */
function undoOfPress(state: OrgThreadsState, e: RequestEntry, names: readonly string[], patch: OrgThreadPatch | undefined, release: (key: string, names: readonly string[]) => void): (() => void) | undefined {
  const boxes = e.r.no !== undefined ? pressBoxes(e, names) : (patch?.ack_answers?.map((a) => a.id) ?? []);
  if (!boxes.length) return undefined;
  const t = state.threads?.find((x) => x.id === e.t.id);
  const rec = [...(t?.ackUndo ?? [])].reverse().find((r) => r.boxes.length === boxes.length && boxes.every((b) => r.boxes.includes(b)));
  if (!rec) return undefined;
  return () => { void state.update(e.t.id, { unack: { at: rec.at, boxes: [...rec.boxes] } }).then((ok) => { if (ok) release(e.key, names); }); };
}

function GroupThreads({ groups, g, name, now, stay, acts, owner, onOpen }: { groups: RequestGroups; g: keyof RequestGroups; name: string; now: number; stay: ReturnType<typeof useRequestStay>; acts: RequestActs; owner: Task | undefined; onOpen: (id: string) => void }) {
  return (
    <ul className="org-request-threads">
      {groups[g].map((row) => (
        <li key={row.t.id} className="org-request-thread" data-testid="org-request-thread" data-thread-id={row.t.id}>
          <ThreadHeader t={row.t} elsewhere={row.elsewhere} onOpen={() => onOpen(row.t.id)} state={acts.state} />
          <ThreadWriteFailure t={row.t} state={acts.state} />
          {row.requests.map((e) => <RequestBlock key={e.key} e={e} name={name} now={now} stay={stay} acts={acts} owner={owner} />)}
        </li>
      ))}
    </ul>
  );
}

const countWords = (n: number) => `${n} ${n === 1 ? 'request' : 'requests'}`;
