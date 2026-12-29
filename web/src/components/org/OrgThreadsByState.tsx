/**
 * A node's Threads in their groups (core/org/thread-groups.ts), wherever the list is drawn: which
 * places group, and under which switches, is one rule (thread-list-place.ts). Needs you comes first and is always open (what he decides and what he reads, one head: thread-groups.ts headOf); Working,
 * Waiting / Snoozed, Acknowledged, Closed and Archived follow, each folded to one line with its
 * count until he opens it (FOLDED_GROUPS). No row of chips by state (2026-11-21, the user: "the default is
 * the view you need: Needs you first, then Done, and the rest auto collapsed"; a filter row whose
 * default was All showed every group's cards). The chips by where a thread came from, above these
 * groups once a task below has a thread here, are another filter (ThreadOriginFilter.tsx). What he opens is plain state of the view, never
 * remembered: leaving the view and coming back shows every fold folded again (`opened`, kept by
 * OrgThreads so a thread line or Show can open a fold). A group with no card draws nothing. Each
 * thread is drawn by the same card every Threads surface uses (OrgThreads ThreadItem), passed in.
 *
 * The folded groups come after Done in the list and scroll with it: they show only once he scrolls
 * down to them (2026-11-23, the user: "只有我当 scroll 到下面的时候，它才会显示 ... 它其实没有那么
 * 重要"; they had been pinned along the pane's bottom since 2026-11-22).
 *
 * A card that leaves a group on screen leaves a line in its place for a few seconds (thread-moves.ts).
 *
 * With every group folding (experiment threads_fold_by_state, `foldsOn`; thread-group-folds.ts):
 * Needs you first (what he decides and what he reads, one head), open at first but folding by its head too, then Watching and
 * the other groups folded, then Pending triage last. Which groups show their cards is the list's
 * (`shown`, useThreadListFolds.ts), his choice kept; a folded head carries the unread dot when
 * something in it is for him.
 */
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { jumpTo } from '@/hooks/scroll-jump';
import { focusUnlessTyping, isTypingField } from '@/utils/focus-unless-typing';
import { Fragment, useContext, useEffect, useRef, type ReactNode, type RefCallback } from 'react';
import { NoticeClose } from '@/components/common/NoticeClose';
import type { Task } from '@open-walnut/core';
import type { OrgThread } from '@/api/org-threads';
import { FOLDED_GROUPS, FOR_HIM_GROUPS, THREAD_GROUPS, groupLabel, type ThreadGroup } from '@open-walnut/thread-groups';
import { CARD_HEAD } from './thread-focus';
import { useExperimental } from '@/hooks/useExperimental';
import { useLightCard } from './light-card';
import { cardsOf, MOVE_NOTE_MS, useThreadMoves, type ThreadMove } from './thread-moves';
import { AckStayContext } from './useAckStay';
import { stayHold } from './ack-stay-draw';
import { focusBackIn, focusCard } from './ack-stay-focus';
import { GroupCount, ThreadGroupHead } from './ThreadGroupHead';
import { needsAmong } from './thread-needs-him';
import { countedIn } from './thread-cards-tree-model';
import { FOLD_ORDER } from './thread-group-folds';
import { feedItems } from './FeedDots';
import type { FeedHold } from './useFeedHold';
import { EmptyState } from '@/components/common/EmptyState';
import { COVER_LIST_PROPS } from './leave-motion-names';

/** What a card's line says happened: the words, then the group's name. */
export interface MoveSaid { word: string; name?: string }

/** What an empty threads list says it is for (both list layouts). */
/** Where this is and why it is empty, in one line that never carries the node's long title. */
export const THREADS_EMPTY_HINT = 'Each request you send becomes a thread here, one per subject.';

const NO_MOVES: ThreadMove[] = [];

/** One move of one card: a rename keeps it, a new move from another place is another line. */
const moveKey = (m: ThreadMove) => `moved-${m.id}-${m.from}-${m.index}`;

/** A group's head: a heading (open groups take a focus handed to them, never a Tab stop). */
const headOf = (root: Element | null | undefined, g: ThreadGroup) =>
  root?.querySelector<HTMLElement>(`[data-testid="org-thread-group"][data-group="${g}"] [data-testid="org-thread-group-head"]`) ?? null;

/** The card the focus is in: its id, and its group and place there (null in Watching or a portalled menu). */
interface FocusPlace { id: string; group: ThreadGroup; index: number }
function placeOf(el: Element, groups: Record<ThreadGroup, OrgThread[]>): FocusPlace | null {
  const card = el.closest<HTMLElement>('[data-testid="org-thread"]:not([data-copy])');
  const group = card?.closest<HTMLElement>('[data-testid="org-thread-group"]')?.dataset.group as ThreadGroup | undefined;
  const id = card?.dataset.threadId;
  if (!id || !group || !groups[group]) return null;
  return { id, group, index: Math.max(0, groups[group].findIndex((t) => t.id === id)) };
}

/** The card of `at` still drawn in its group in these Threads (never a copy of it, nor one under a cover, nor the card moved to another group). */
const cardStill = (root: HTMLElement, at: FocusPlace): HTMLElement | null =>
  Array.from(root.querySelectorAll<HTMLElement>(`[data-testid="org-thread-group"][data-group="${at.group}"] [data-testid="org-thread"][data-thread-id="${CSS.escape(at.id)}"]:not([data-copy])`)).find((c) => !c.closest('[inert]')) ?? null;

/**
 * The focus dropped to the page because the card it was in left (a move, his Acknowledge, a read
 * from another screen): the line the card left takes it (its Show; its group's head when he was
 * typing), and with no line (his own Acknowledge leaves none, thread-moves.ts) the card that took its
 * place, or the one before it, or its group's head; never the page (2026-11-25).
 */
function keepFocusHome(root: HTMLElement | null, at: FocusPlace | null, groups: Record<ThreadGroup, OrgThread[]>, typing: boolean, stillOurs: () => boolean): void {
  const active = document.activeElement;
  if (!root || !stillOurs() || (active && active !== document.body)) return;
  const line = at
    ? root.querySelector<HTMLElement>(`[data-testid="org-thread-move-note"][data-moved-id="${CSS.escape(at.id)}"]`)
    : [...root.querySelectorAll<HTMLElement>('[data-testid="org-thread-move-note"]')].at(-1) ?? null;
  if (line) {
    const from = at?.group ?? (line.closest<HTMLElement>('[data-testid="org-thread-group"]')?.dataset.group as ThreadGroup | undefined);
    (typing && from ? headOf(root, from) : line.querySelector<HTMLElement>('button'))?.focus({ preventScroll: true });
    return;
  }
  if (!at) return;
  // The card did not leave: it greyed in place and took its key (his Acknowledge, his ×), or the key he
  // pressed was disabled. The focus goes back into that same card, never on to another one or a head
  // (2026-12-24: Enter on a card's × left the focus on the group's head). From a field he typed in: the
  // card itself, never a key his next keystroke would press.
  const same = cardStill(root, at);
  if (same) { if (typing) focusCard(same); else focusBackIn(same); return; }
  const list = groups[at.group];
  const next = list[at.index] ?? list[at.index - 1];
  const card = !typing && next ? root.querySelector<HTMLElement>(`[data-testid="org-thread-group"][data-group="${at.group}"] [data-testid="org-thread"][data-thread-id="${CSS.escape(next.id)}"] ${CARD_HEAD}`) : null;
  (card ?? headOf(root, at.group) ?? root.querySelector<HTMLElement>('[data-testid="org-thread-group-head"]'))?.focus({ preventScroll: true });
}

/** The line a card left in its place: where it is now, Show to open that group and bring the card
 *  into view. It goes by itself MOVE_NOTE_MS after it showed: a read that moved the card on out of
 *  sight only renames it, a new move (another group left: moveKey) is a new line with its own
 *  clock. Its × takes it away at once. One holding the focus hands it to its group's head, never to
 *  the page. `kept` (threads_ack_clear: where he has the Clear key no clock takes anything he sees
 *  out of its place): no clock; it stays for the visit until his × or its Show (2026-12-23: its end
 *  6 s after his Send moved the cards below it up 38 px while he read them). */
function MoveNote({ m, onShow, onDone, said, kept = false }: { m: ThreadMove; onShow: (m: ThreadMove) => void; onDone: (id: string) => void; said?: MoveSaid | null; kept?: boolean }) {
  const ref = useRef<HTMLLIElement>(null);
  const leave = useLeanCallback(() => {
    const li = ref.current;
    if (li?.contains(document.activeElement)) focusUnlessTyping(headOf(li.closest('[data-testid="org-thread-groups"]'), m.from), { preventScroll: true });
    onDone(m.id);
  }, [m.id, m.from, onDone]);
  // A fold that takes in another card, or a batch of closes that grows (thread-moves.ts foldStanding), starts its clock again.
  const count = m.batch ?? cardsOf(m).length;
  useEffect(() => {
    if (kept) return;
    const id = window.setTimeout(leave, MOVE_NOTE_MS);
    return () => window.clearTimeout(id);
  }, [m.id, count, leave, kept]);
  return (
    <li ref={ref} className="org-thread-move-note" data-testid="org-thread-move-note" data-moved-id={m.id} data-to={m.to} data-no-clock={kept || undefined} {...(m.ids ? { 'data-count': m.ids.length } : {})} role="status">
      {/* Where it is now first: a long title gives way, never the group. Many finished closes at once: one line, their count (thread-moves.ts foldMoves). */}
      {/* What happened, when the list knows (movesSaid: a Snooze), else where it went. */}
      <span className="org-thread-move-to">{m.ids ? `${m.ids.length} moved to ${groupLabel(m.to)}` : said ? `${said.word}${said.name ? ` ${said.name}` : ''}` : `Moved to ${groupLabel(m.to)}`}</span>
      <span className="org-thread-move-words" hidden={!!m.ids}>{m.ids ? '' : `\u201c${m.title}\u201d`}</span>
      <button type="button" className="org-thread-link" data-testid="org-thread-move-show" onClick={() => onShow(m)}>Show</button>
      <NoticeClose onClose={leave} label="Remove this note" testId="org-thread-move-close" className="org-thread-move-close" />
    </li>
  );
}

/**
 * A node's Threads with nothing in them: what the view is and why it is empty, one short line under
 * the title (the site's empty rule, .claude/skills/walnut-ui-requirements/standard.md), and no
 * button: a new topic is not a thread (OrgThreads). The line stays on screen, never only in a hover
 * text (2026-11-23, UI audit: it had gone into a title attribute). The session pane narrows to it
 * (threads-empty-mark.ts, session-threads.css). Both views draw it (OrgThreads, and this one under brief_off).
 */
export function ThreadsEmpty({ line }: { line?: RefCallback<HTMLElement> }) {
  return (
    <div ref={line} className="org-threads-empty-row" data-testid="org-threads-empty-row">
      <EmptyState size="row" title="Nothing open yet" hint={THREADS_EMPTY_HINT} testId="org-threads-empty" />
    </div>
  );
}

export function OrgThreadsByState({ emptyLine, groups, relatives, needs, shown, foldsOn = false, newsOf, onOpen, feed, card, name, owner, onShowThread, epoch = 0, watching, triage, movesStay, movesSaid, noMoveLines = false }: {
  /** The empty line's ref (useThreadsEmptyMark): the pane narrows to it. */
  emptyLine?: RefCallback<HTMLElement>;
  groups: Record<ThreadGroup, OrgThread[]>;
  /** The Tree: the rows of `groups` that stand in a group only with their family (thread-cards-tree-model.ts relativeIn). Each head counts its own cards and says these after them. None: every row is its group's own. */
  relatives?: ReadonlySet<OrgThread> | null;
  /** The cards that still need him (thread-needs-him.ts): the heads of the two groups for him count theirs. None given: every head counts its cards. */
  needs?: ReadonlySet<string> | null;
  /** The groups whose cards are drawn: Needs you always, a folded one he opened (useThreadListFolds.ts). */
  shown: ReadonlySet<ThreadGroup>;
  /** Every group folds, Pending triage last (threads_fold_by_state). */
  foldsOn?: boolean;
  /** Something in a group is for him (thread-group-folds.ts groupHasNews): its folded head's dot. */
  newsOf?: (g: ThreadGroup, list: readonly OrgThread[]) => boolean;
  onOpen: (g: ThreadGroup, open: boolean) => void;
  /** threads_feed_stable: the cards that wait at their places behind a dot (useFeedHold.ts), still counted on their heads. */
  feed?: FeedHold | null;
  card: (t: OrgThread) => ReactNode;
  name: string;
  /** The node's own task: the empty view's New topic picks it. */
  owner?: Task | undefined;
  /** Bring a card into view and mark it a moment (thread-focus.ts), after its group opened. */
  onShowThread?: (id: string) => void;
  /** Reads that caught the pane up (useOrgThreads catchUp): no move is drawn across one. */
  epoch?: number;
  /** His Watching group (OrgThreadsWatching), drawn first: each of its threads is in its own group too. */
  watching?: ReactNode;
  /**
   * Pending triage (ThreadTriageGroup), drawn after the groups for him and before the folded ones,
   * In progress first (2026-12-03, the user: "should be after the need before inprogress"). With no
   * card in any group it stands alone under Watching, never with the empty line.
   */
  triage?: ReactNode;
  /** A move whose card stays in its place, greyed, saying where it went (leave-motion-stay.ts staysForMove): no line of its own then. */
  movesStay?: ((m: ThreadMove) => boolean) | undefined;
  /** What a one-card line says happened (thread-went.ts wentOf: "Snoozed until 4 PM"); none: "Moved to". A card his own stay let go has no line (b46159a8a1). */
  movesSaid?: ((m: ThreadMove) => MoveSaid | null) | undefined;
  /** The Tree (thread-cards-tree.tsx): a family stands in one group, so a sub-thread that changes its group takes its relatives with it, and none of them leaves a "Moved to" line. */
  noMoveLines?: boolean;
}) {
  // A card his press holds greyed leaves no line when its stay lets it go (thread-moves.ts `stay`).
  const stays = useContext(AckStayContext);
  const { moves: found, dismiss } = useThreadMoves(groups, shown, epoch, (id) => stayHold(stays, id));
  const moves = noMoveLines ? NO_MOVES : found;
  // Where he clears greyed things himself, a move's line goes by no clock either (MoveNote `kept`).
  const keepLines = useExperimental('threads_ack_clear');
  const light = useLightCard();
  const rootRef = useRef<HTMLDivElement>(null);
  // The focus was in these Threads (a card's button, its menu portalled out but still its child):
  // when the card it was on leaves, the focus would drop to the page (keepFocusHome).
  const hadFocus = useRef(false);
  // Typing in a card's box when the card goes: the next key must not press what takes the focus (a
  // review: a space would act on the line), so a text field's focus goes to the group's head.
  const wasTyping = useRef(false);
  // The card the focus is in and its place, kept current while it is there.
  const focusAt = useRef<FocusPlace | null>(null);
  useEffect(() => {
    const root = rootRef.current;
    const active = document.activeElement;
    if (root && active && root.contains(active)) { focusAt.current = placeOf(active, groups) ?? focusAt.current; return; }
    if (!hadFocus.current || (active && active !== document.body)) return;
    // Its line is drawn in the commit the card leaves (useThreadMoves, a layout effect), ahead of this frame.
    const id = requestAnimationFrame(() => keepFocusHome(rootRef.current, focusAt.current, groups, wasTyping.current, () => hadFocus.current));
    return () => cancelAnimationFrame(id);
  }, [moves, groups]);
  if (!THREAD_GROUPS.some((g) => groups[g].length > 0)) return triage ? <>{watching}{triage}</> : <ThreadsEmpty line={emptyLine} />;
  // Show opens the card's group, brings the card's top into view and hands the focus to that
  // group's head, so a keyboard keeps its place.
  const show = (m: ThreadMove) => {
    dismiss(m.id);
    if (!shown.has(m.to)) onOpen(m.to, true);
    onShowThread?.(cardsOf(m)[0]!);
    requestAnimationFrame(() => headOf(rootRef.current, m.to)?.focus({ preventScroll: true }));
  };
  const section = (g: ThreadGroup): ReactNode => {
    const list = groups[g];
    // Over lighter cards those for him have no heading to the eye: it is there to be read out, and always open (useThreadListFolds.ts).
    const unseen = light && FOR_HIM_GROUPS.includes(g);
    const folds = !unseen && (foldsOn || FOLDED_GROUPS.includes(g));
    const open = shown.has(g);
    // A folded line goes only when every card it stands for stays in its place.
    const notes = open ? moves.filter((m) => m.from === g && !(movesStay && cardsOf(m).every((id) => movesStay({ ...m, id, ids: undefined })))) : [];
    if (!list.some((t) => !feed?.waiting.has(t.id)) && !notes.length) return null;
    // Each line stands where its card stood, among the cards still there.
    const items: ReactNode[] = open ? feedItems(list, feed, (t) => card(t)) : [];
    for (const m of [...notes].sort((a, b) => b.index - a.index)) items.splice(Math.min(m.index, items.length), 0, <MoveNote key={moveKey(m)} m={m} onShow={show} onDone={dismiss} said={m.ids ? null : movesSaid?.(m) ?? null} kept={keepLines} />);
    const label = <span className="org-thread-group-label">{groupLabel(g)}</span>;
    // The head counts the group's own cards, as the List's does; the relatives a family brought here are said after them.
    const { own, related } = countedIn(list, relatives);
    // Needs you says how many of its cards still need him: the tab's number.
    const counted = needs && FOR_HIM_GROUPS.includes(g) ? { needs: needsAmong(own, needs) } : {};
    return (
      <section
        key={g} className="org-thread-group" data-testid="org-thread-group" data-group={g} data-open={open ? 'true' : 'false'}
      >
        {folds
          ? (
            <ThreadGroupHead open={open} count={own.length} cards={own} {...counted} related={related} news={foldsOn && !!newsOf?.(g, list)} onClick={(e) => {
              onOpen(g, !open);
              // Opened below the fold of the pane, its cards would start off screen and the click look
              // like nothing (2026-11-21 review): the head goes to the top, its cards under it.
              const head = e.currentTarget;
              if (!open) requestAnimationFrame(() => jumpTo(head, { block: 'start', behavior: 'smooth' }));
            }}>
              {label}
            </ThreadGroupHead>
          )
          : <h3 className={`org-thread-group-head${unseen ? ' thread-light-unseen' : ''}`} data-testid="org-thread-group-head" tabIndex={-1}>{label}<GroupCount count={own.length} cards={own} {...counted} related={related} /></h3>}
        {open && <ul className="org-thread-list" {...COVER_LIST_PROPS} data-testid="org-thread-list" data-show={g}>{items}</ul>}
      </section>
    );
  };
  return (
    <div
      ref={rootRef} className={`org-thread-groups${light ? ' thread-light-groups' : ''}`} data-testid="org-thread-groups"
      onFocus={(e) => { hadFocus.current = true; wasTyping.current = isTypingField(e.target); focusAt.current = placeOf(e.target, groups) ?? focusAt.current; }}
      onBlur={(e) => { if (!e.relatedTarget || !(e.currentTarget.contains(e.relatedTarget as Node))) hadFocus.current = false; }}
    >
      {foldsOn ? FOLD_ORDER.map((f) => (f === 'watching' || f === 'triage' ? <Fragment key={f}>{f === 'watching' ? watching : triage}</Fragment> : section(f))) : (<>
        {watching}
        {FOR_HIM_GROUPS.map((g) => section(g))}
        {triage}
        {FOLDED_GROUPS.map((g) => section(g))}
      </>)}
    </div>
  );
}
