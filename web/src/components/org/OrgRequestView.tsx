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
import { useMemo } from 'react';
import type { Task } from '@open-walnut/core';
import type { ImageAttachment } from '@/api/chat';
import { useMinuteNow } from '@/utils/minute-clock';
import { useExperimentalFlags } from '@/hooks/useExperimental';
import { cardView, replyIsCardIn, sharedAnswers } from '@open-walnut/thread-view';
import type { OrgThread } from '@/api/org-threads';
import { usePageView } from '@/utils/view-memory';
import { LoadingState } from '@/components/common/EmptyState';
import type { OrgThreadsState } from './useOrgThreads';
import type { OnFollowUp } from './thread-card-answer';
import { ACK_WORD, REPLIED_WORD, choseWord } from './stay-words';
import { useRequestStay } from './useRequestStay';
import { entriesOf, groupCounts, requestGroups, REQUEST_GROUPS, REQUEST_GROUP_LABEL, type LegacyEntry, type RequestEntry, type RequestGroups } from './request-view-model';
import { RequestBlock, ThreadHeader, type RequestActs } from './request-view-cards';
import '@/styles/org-requests.css';

const PAGE = 'threads-requests';
const isText = (v: unknown): v is string => typeof v === 'string';
const isFlag = (v: unknown): v is boolean => typeof v === 'boolean';

export interface OrgRequestViewProps {
  name: string;
  owner?: Task;
  state: OrgThreadsState;
  onFollowUp: OnFollowUp;
  now?: number;
}

export function OrgRequestView({ name, owner, state, onFollowUp, now: nowGiven }: OrgRequestViewProps) {
  const all = state.threads;
  const ownNow = useMinuteNow(nowGiven === undefined && !!all?.length);
  const now = nowGiven ?? ownNow;
  const node = owner?.id ?? name;
  const stay = useRequestStay();
  // The thread page he has open, and whether Done is unfolded: kept per node (view-memory.ts).
  const [threadId, setThreadId] = usePageView(PAGE, `thread:${node}`, '', isText);
  const [doneUnfolded, setDoneUnfolded] = usePageView(PAGE, `done:${node}`, false, isFlag);
  const groups = useMemo(() => requestGroups(all ?? [], now, stay.placed), [all, now, stay.placed]);
  const counts = groupCounts(groups);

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
  const acts = useMemo<RequestActs>(() => {
    const send = async (e: RequestEntry, text: string, images?: ImageAttachment[]) => (onFollowUp ? onFollowUp(e.t.id, text, images).catch(() => false) : false);
    return {
      canSend: !!onFollowUp,
      entries: entriesFor,
      ack: (e, patch, names) => {
        const undo = stay.press(groups, e.key, names, ACK_WORD);
        void state.update(e.t.id, patch, undefined, { held: true }).then((ok) => { if (!ok) undo(); });
      },
      choose: async (e, name, label) => {
        const undo = stay.press(groups, e.key, [name], choseWord(label));
        const ok = await send(e, label);
        if (!ok) undo();
        return ok;
      },
      reply: async (e, names, text, images) => {
        const undo = names.length ? stay.press(groups, e.key, names, REPLIED_WORD) : () => {};
        const ok = await send(e, text, images);
        if (!ok) undo();
        return ok;
      },
    };
  }, [onFollowUp, state, stay, groups, entriesFor]);

  const open = threadId ? (all ?? []).find((t) => t.id === threadId) : undefined;
  if (all === null) return <div className="org-requests" data-testid="org-requests">{state.error ? <p className="org-thread-error">{state.error}</p> : <LoadingState size="section" title="Loading threads…" />}</div>;
  if (open) {
    const entries = entriesOf(open);
    const tno = (open as typeof open & { tno?: number }).tno;
    return (
      <div className="org-requests is-page" data-testid="org-requests" data-view="thread" data-thread-id={open.id}>
        <header className="org-request-page-head">
          <button type="button" className="btn btn-link org-request-link" data-testid="org-request-back" onClick={() => setThreadId('')}>{'←'} All threads</button>
          <h3 className="org-request-page-title" data-testid="org-request-page-title">{tno ? `T${tno} ` : ''}{open.title}</h3>
          <p className="org-request-page-counts" data-testid="org-request-page-counts">{pageCounts(entries)}</p>
        </header>
        {entries.map((e) => <RequestBlock key={e.key} e={e} name={name} now={now} stay={stay} acts={acts} owner={owner} page />)}
        {!entries.length && <p className="org-request-note">Nothing in this thread yet.</p>}
      </div>
    );
  }
  const empty = REQUEST_GROUPS.every((g) => !groups[g].length);
  return (
    <div className="org-requests" data-testid="org-requests" data-view="list" {...(stay.until ? { 'data-stay-until': String(stay.until) } : {})}>
      {state.error && <p className="org-thread-error" data-testid="org-threads-error">{state.error}</p>}
      {empty && <p className="org-request-note" data-testid="org-requests-empty">No requests yet. What you ask {name} shows here.</p>}
      {REQUEST_GROUPS.map((g) => groups[g].length > 0 && (
        <section key={g} className={`org-request-group is-${g}`} data-testid="org-request-group" data-group={g}>
          <h4 className="org-request-group-head">
            {g === 'done'
              ? <button type="button" className="org-request-group-toggle" data-testid="org-request-done-toggle" aria-expanded={doneUnfolded} onClick={() => setDoneUnfolded((v) => !v)}>{REQUEST_GROUP_LABEL[g]} <span className="org-request-count">{countWords(counts[g])}</span> <span aria-hidden="true">{doneUnfolded ? '▾' : '▸'}</span></button>
              : <>{g === 'needs' && <span className="wn-dot" aria-hidden="true" />}{REQUEST_GROUP_LABEL[g]} <span className="org-request-count">{countWords(counts[g])}</span></>}
          </h4>
          {(g !== 'done' || doneUnfolded) && <GroupThreads groups={groups} g={g} name={name} now={now} stay={stay} acts={acts} owner={owner} onOpen={setThreadId} />}
        </section>
      ))}
    </div>
  );
}

function GroupThreads({ groups, g, name, now, stay, acts, owner, onOpen }: { groups: RequestGroups; g: keyof RequestGroups; name: string; now: number; stay: ReturnType<typeof useRequestStay>; acts: RequestActs; owner: Task | undefined; onOpen: (id: string) => void }) {
  return (
    <ul className="org-request-threads">
      {groups[g].map((row) => (
        <li key={row.t.id} className="org-request-thread" data-testid="org-request-thread" data-thread-id={row.t.id}>
          <ThreadHeader t={row.t} elsewhere={row.elsewhere} onOpen={() => onOpen(row.t.id)} />
          {row.requests.map((e) => <RequestBlock key={e.key} e={e} name={name} now={now} stay={stay} acts={acts} owner={owner} />)}
        </li>
      ))}
    </ul>
  );
}

const countWords = (n: number) => `${n} ${n === 1 ? 'request' : 'requests'}`;

/** "1 needs you · 2 for your information": the thread's own figure is only its requests' counts. */
function pageCounts(entries: readonly RequestEntry[]): string {
  const parts: string[] = [];
  for (const g of REQUEST_GROUPS) {
    const n = entries.filter((e) => e.r.status === g).length;
    if (n) parts.push(`${n} ${REQUEST_GROUP_LABEL[g].toLowerCase()}`);
  }
  return parts.join(' · ') || 'No requests';
}
