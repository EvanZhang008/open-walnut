/**
 * Watching on the new Threads screen (experiment threads_request_view, OrgRequestView.tsx): the
 * threads he watches, a group of their own at the top of the list, each also in its status groups
 * below. The one Watching the cards have (OrgThreadsWatching, drawn by OrgThreads as the list's
 * part): oldest watch first (watchingOf), his drag by the grip writes the new order as each thread's
 * `watch_at`, its fold kept. A row (this file) is the thread's header, whose title opens its page,
 * and the counts of its requests.
 */
import type { OrgThread } from '@/api/org-threads';
import type { OrgThreadsState } from './useOrgThreads';
import type { WatchingCopy } from './OrgThreadsWatching';
import { WatchGrip } from './watch-grip';
import { ThreadHeader } from './request-view-cards';
import { entriesOf, REQUEST_GROUPS, REQUEST_GROUP_LABEL, type RequestEntry } from './request-view-model';

/** "1 needs you · 2 for your information": the thread's own figure is only its requests' counts. */
export function pageCounts(entries: readonly RequestEntry[]): string {
  const parts: string[] = [];
  for (const g of REQUEST_GROUPS) {
    const n = entries.filter((e) => e.r.status === g).length;
    if (n) parts.push(`${n} ${REQUEST_GROUP_LABEL[g].toLowerCase()}`);
  }
  return parts.join(' · ') || 'No requests'; // empty-state-ok: the words of a count line, never a state of its own
}

/** One watched thread in Watching: its grip, its header (the title opens its page) and its requests' counts. */
export function RequestWatchRow({ t, copy, state, onOpen }: { t: OrgThread; copy: WatchingCopy; state: OrgThreadsState; onOpen: (id: string) => void }) {
  return (
    <li ref={copy.setNodeRef} style={copy.style} className={`org-thread org-request-watch${copy.dragging ? ' is-dragging' : ''}`} data-testid="org-request-watch" data-thread-id={t.id} data-copy="watching">
      <WatchGrip title={t.title} copy={copy} />
      <ThreadHeader t={t} elsewhere={0} onOpen={() => onOpen(t.id)} state={state} />
      <p className="org-request-note" data-testid="org-request-watch-counts">{pageCounts(entriesOf(t))}</p>
    </li>
  );
}
