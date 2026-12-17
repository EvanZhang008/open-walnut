/**
 * On the new Threads screen (experiment threads_request_view): the threads whose old card has actions
 * the new cards do not have, drawn with that same old card (OrgThreads.tsx ThreadItem, the component
 * the switch-off screen draws) in a section of their own among the request groups (OrgRequestView, oldCardsAfter), so a leader loses
 * nothing it handles in Threads today:
 *   - a thread popped up here from a task below (`owner`): its card answers that task's ask
 *     (PoppedThreadCard), which the new cards cannot;
 *   - a thread an approval waits on (ThreadApprovals): its card holds the approval's keys.
 * Such a thread is drawn here alone, never in the request groups too (OrgRequestView `oldIds`). Each
 * card's controls write as they do on the old screen, under that screen's own stay keeper (useAckStay),
 * which holds every press here (`every`: his Follow up and Snooze too; `folds`: his ×) and also decides which threads
 * the section holds: a card he pressed keeps its place, greyed, for the whole stay, never moved to a
 * group because the server filed his press (useOldCards; QA recheck 2026-12-10).
 *
 * A card that leaves the section goes as one leaves the old list, through the same close motion and
 * resolver (useLeaveMotion, thread-went.ts useWentOf; 2026-12-10 UI review 2): the node moving it to a
 * request group leaves its greyed copy saying "Moved to <that group>", the name a link to its page; his
 * own stay letting it go leaves nothing where it stood (main b46159a8a1).
 */
import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useExperimental } from '@/hooks/useExperimental';
import type { Task } from '@open-walnut/core';
import { sharedAnswers } from '@open-walnut/thread-view';
import type { OrgThread } from '@/api/org-threads';
import { useWaitingApprovals } from '@/components/approvals/ThreadApprovals';
import { AtWorkProvider, useWorkingTasks } from './at-work-hooks';
import { AckClearContext, useAckStay, useStayClear, type AckStayList } from './useAckStay';
import { ThreadLayersContext, useThreadLayersValue } from './thread-layers-context';
import type { OrgThreadsState } from './useOrgThreads';
import type { RequestGroups } from './request-view-model';
import { OLD_CARDS_LABEL, oldCardTargets, oldCardThreads, oldTargetLabel } from './request-view-old-model';
import { useLeaveMotion } from './useLeaveMotion';
import { useWentOf } from './thread-went';
import { StayKeysInViewContext } from './stay-label';
import { stayPresses, type StayPresses } from './stay-press-place';
import { oldCardsOnward } from './ack-stay-focus';
import type { ScreenClear } from './request-view-clear';

/** What one old card is drawn with: the node's threads, their shared answers, the stay's state, the clock. */
export interface OldCardContext { all: readonly OrgThread[]; shared: ReadonlySet<string>; state: OrgThreadsState; now: number }
export type OldCard = (t: OrgThread, ctx: OldCardContext) => ReactNode;

export { OLD_CARDS_LABEL };

/** No card of the section counts as seen for a node's close (useAckStay `seen`, node-close-stay.ts). */
const NONE_SEEN = (): boolean => false;

/**
 * The section's threads, how many approvals wait on each, the stay keeper its cards are drawn and pressed
 * through, and its key. `shown`: the section is drawn (it has a card, or the copy of its last card that
 * went still plays in it: `linger`); `needs`: one of its cards waits on him, as last drawn with cards.
 */
export interface OldCards { threads: OrgThread[]; waiting: ReadonlyMap<string, number>; stay: AckStayList; key: string; shown: boolean; needs: boolean; linger: Linger; presses: StayPresses }

/**
 * The section as its last card goes (2026-12-12 UI review r2, blocker 1: when the last old card moved, the
 * section unmounted with it and its "Moved to <group>" line never showed): kept drawn, its list empty, in
 * the place it had (`needs` as it was), while that card's copy plays in it; `last` the section as drawn
 * with cards in the commit before (null: it had none), `keep` called once the motion has the card.
 */
interface Linger { last: { needs: boolean } | null; keep: (playing: boolean) => void; idle: () => void }
type Kept = { needs: boolean } | false | null;

/**
 * Where a card that leaves the section may go (OrgRequestView): the request groups as drawn, and the way to a thread's page.
 * `clear`: the screen's one Clear all, which the section's own is a part of (request-view-clear.tsx).
 */
export interface OldCardsAt { groups: RequestGroups; go: (id: string) => void; clear?: ScreenClear }
/** Given by OrgRequestView around the section; none: no copy says where a card went (the plain leave). */
export const OldCardsAtContext = createContext<OldCardsAt | null>(null);

/**
 * The node's threads drawn with their old card, read from the rows as the section's stay draws them
 * (each card he pressed as it stood at his press) and held there with their order while the stay
 * runs (request-view-old-model.ts oldCardThreads); read again when the threads, the approvals or the stay change.
 */
export function useOldCards(given: OrgThreadsState, node: string, tasks: readonly Task[], now: number): OldCards {
  // A node's close of a thread never stays here (NONE_SEEN): the stay decides which threads the section
  // holds, so any thread of the node it closed would come into it; the section's cards leave as they did.
  // `folds`: his × on a card greys it in place too, and folds it to its line when the stay ends.
  // `liveUndo`: his Undo of the card's own press ends its grey at once (QA 2026-12-14: grey 2.5 s on a busy host).
  // `onward`: the focus past what he greyed stays in his view, else on the card's own label (ack-stay-focus.ts oldCardsOnward).
  const key = `${node}|old-cards`;
  // His presses on the cards, by card, one store per node: a stay's label drawn at his press reads it (stay-press-place.ts).
  const presses = useMemo(() => stayPresses(), [key]); // eslint-disable-line react-hooks/exhaustive-deps
  const onward = useMemo(() => oldCardsOnward(presses), [presses]);
  const stay = useAckStay(given, key, { every: true, seen: NONE_SEEN, node, folds: true, liveUndo: true, onward });
  const rows = stay.state.threads;
  const waiting = useWaitingApprovals(rows, tasks);
  const held = stay.greyed.stays;
  // A card's press is let go once its stay ends: a later stay there never reads it.
  useEffect(() => presses.settle(new Set(held.keys())), [presses, held]);
  // The section's order as last drawn: kept while a card he pressed stays (nothing in it moves meanwhile).
  const order = useRef<readonly string[] | null>(null);
  const threads = useMemo(() => oldCardThreads(rows ?? [], waiting, now, held, held.size ? order.current : null), [rows, waiting, now, held]);
  order.current = threads.map((t) => t.id);
  const needs = threads.some((t) => t.state === 'needs' || waiting.has(t.id));
  // The section as last drawn with cards, and as kept for its last card's copy (null: not decided; false: ended).
  const drew = useRef<{ needs: boolean } | null>(null);
  const [kept, setKept] = useState<Kept>(null);
  const keep = threads.length ? null : kept ?? drew.current;
  useLayoutEffect(() => {
    drew.current = threads.length ? { needs } : null;
    if (threads.length && kept !== null) setKept(null);
  });
  const linger: Linger = {
    last: threads.length || kept !== null ? null : drew.current,
    // Read once the commit that took the last card out is in: kept while its copy plays, else gone now.
    keep: (playing) => setKept(playing && drew.current ? drew.current : false),
    idle: () => setKept((k) => (k ? false : k)),
  };
  return { threads, waiting, stay, key, shown: threads.length > 0 || !!keep, needs: threads.length ? needs : !!keep && keep.needs, linger, presses };
}

/**
 * Inside the section's own keeper (useAckStay `provide`): tells the screen the section's Clear all, and
 * gives the section's cards the screen's, so a card's "Clear all" here lets every greyed card of the
 * screen go, as the key at the top does (request-view-clear.tsx). Outside the screen: the section's own.
 */
function OldCardsClear({ at, children }: { at: ScreenClear | undefined; children: ReactNode }) {
  const own = useStayClear();
  const tell = at?.tellOld;
  useLayoutEffect(() => {
    if (!tell) return undefined;
    tell(own);
    return () => tell(null);
  }, [own, tell]);
  // Until the screen has heard of it (the commit his first press here is drawn in), the section's own.
  return <AckClearContext.Provider value={at ? at.all ?? own : own}>{children}</AckClearContext.Provider>;
}

export function RequestOldCards({ old, given, tasks, now, card }: {
  old: OldCards; given: OrgThreadsState; tasks: readonly Task[]; now: number; card: OldCard;
}) {
  const at = useContext(OldCardsAtContext);
  const { threads, presses, stay: { state, provide, greyed } } = old;
  const sectionRef = useRef<HTMLElement>(null);
  // As the old list (OrgThreads.tsx): a copy that stays only with the stays and the close motion both on.
  const staysOn = useExperimental('threads_ack_stays');
  const motionOn = useExperimental('threads_close_motion');
  const targets = useMemo(() => (at ? oldCardTargets(threads, at.groups) : null), [threads, at]);
  const went = useWentOf(staysOn && motionOn ? targets : null, given.threads, (id) => at?.go(id), (id) => (greyed.stays.has(id) ? greyed.deadline ?? undefined : undefined), oldTargetLabel);
  const busy = useLeaveMotion(sectionRef, old.key, 'early', went, old.linger.idle);
  // The commit its last card went in: the section stays drawn while that card's copy plays (Linger).
  const { last } = old.linger;
  useLayoutEffect(() => { if (last) old.linger.keep(busy()); });
  const all = given.threads ?? [];
  const shared = useMemo(() => sharedAnswers(all), [all]);
  // From the whole store: the node backs its own threads and is in none of their words (thread-tasks.ts).
  const working = useWorkingTasks();
  const layers = useThreadLayersValue(given.threads, state);
  if (!old.shown) return null;
  return provide(
    <ThreadLayersContext.Provider value={layers}>
      <AtWorkProvider value={working}>
        <OldCardsClear at={at?.clear}>
        {/* A greyed card's Undo stays in his sight with no scroll, and a press none takes back says so (2026-12-12 UI review r2, blocker 2; 2026-12-14). */}
        <StayKeysInViewContext.Provider value={presses}>
        {/* His presses, by card: a label its place would draw out of his view is drawn there (stay-press-place.ts). */}
        <section ref={sectionRef} className="org-request-group is-old" data-testid="org-request-old" data-group="old" onPointerDownCapture={(e) => presses.note(e.target)} onKeyDownCapture={(e) => { if (e.key === 'Enter' || e.key === ' ') presses.note(e.target); }}>
          <h4 className="org-request-group-head">{OLD_CARDS_LABEL}{threads.length > 0 && <> <span className="org-request-count" data-testid="org-request-old-count">{threads.length} {threads.length === 1 ? 'thread' : 'threads'}</span></>}</h4>
          <ul className="org-thread-list">{threads.map((t) => card(t, { all, shared, state, now }))}</ul>
        </section>
        </StayKeysInViewContext.Provider>
        </OldCardsClear>
      </AtWorkProvider>
    </ThreadLayersContext.Provider>,
  );
}
