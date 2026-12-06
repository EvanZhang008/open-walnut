/**
 * A Threads list keeps the cards he acknowledges in place, greyed, until its one timer runs out
 * (experiment threads_ack_stays; the model and its reasons: ack-stay.ts). OrgThreads draws its lists
 * through the state this returns, and its cards and group heads read the greyed set from
 * AckStayContext (ackStayAttrs, AckStayLabel, ThreadGroupHead.tsx GroupCount). Off: the list's own state, untouched.
 *
 * Only a list greys: the card above a chat and a task row's card show one card at a time, draw from
 * the node's own state and keep leaving as they did (tests/web/ack-stay-guard.test.ts).
 *
 * His Acknowledge goes to the server at once, as before (`given.update`); the card he acted on is
 * never taken away in the frame of his action (no `card` is passed on), so it stays drawn, from the
 * row as it stood at his click. A write that fails takes it out of the set: the card is back as it was.
 */
import { createContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { listedForHim } from '@open-walnut/thread-view';
import { useExperimental } from '@/hooks/useExperimental';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { useMinuteNow } from '@/utils/minute-clock';
import { ICON_CHECK } from '@/components/common/Icons';
import type { OrgThreadPatch } from '@/api/org-threads';
import type { OrgThreadsState } from './useOrgThreads';
import { patchLeaves } from './thread-left';
import { ACK_WORD } from './ack-box';
import { NO_STAYS, drawStays, dropStay, releaseIds, settleStays, stayAcked, type AckStays } from './ack-stay';
import { noteReleased } from './ack-stay-release';
import { CARD_ROWS } from './leave-motion-parts';
import '@/styles/thread-ack-stay.css';

/** The greyed cards of the list a card or a group head is drawn in (none outside a list). */
export const AckStayContext = createContext<AckStays>(NO_STAYS);

/** Past the timer's end by more than this when it is seen (a sleep, a hidden tab): the cards go at once, no motion. */
export const LATE_MS = 1_000;

/**
 * Calls `fire` once at `deadline` (Date.now() ms): one timeout, no work in between. The time is read
 * again when it fires and when the page is shown again (a timeout is held back in a hidden tab and
 * across a sleep): before the end it waits for the rest; past it, `fire(late)` at once, `late` when
 * it is seen more than LATE_MS after the end or the page is hidden (nothing to watch leave). The
 * returned stop cancels it.
 */
export function armDeadline(deadline: number, fire: (late: boolean) => void): () => void {
  const doc = typeof document === 'undefined' ? null : document;
  let id: ReturnType<typeof setTimeout> | undefined;
  let on = true;
  const stop = () => { on = false; clearTimeout(id); doc?.removeEventListener('visibilitychange', shown); };
  const check = () => {
    if (!on) return;
    clearTimeout(id);
    const now = Date.now();
    if (now < deadline) { id = setTimeout(check, deadline - now); return; }
    stop();
    fire(now - deadline > LATE_MS || doc?.visibilityState === 'hidden');
  };
  const shown = () => { if (doc?.visibilityState !== 'hidden') check(); };
  doc?.addEventListener('visibilitychange', shown);
  check();
  return stop;
}

export interface AckStayList {
  /** The list's state: its rows with each greyed card as it stood, its Acknowledge greying the card. */
  state: OrgThreadsState;
  /** The list's tree, with its greyed set for its cards and heads. */
  provide: (tree: ReactNode) => ReactNode;
  /** The greyed set itself (none while the switch is off). */
  greyed: AckStays;
}

/** `key`: what the list shows (a node); another one shown starts with none greyed. */
export function useAckStay(given: OrgThreadsState, key: string): AckStayList {
  const on = useExperimental('threads_ack_stays');
  const [held, setHeld] = useState<{ key: string; m: AckStays }>({ key, m: NO_STAYS });
  if (held.key !== key) setHeld({ key, m: NO_STAYS });
  const base = on && held.key === key ? held.m : NO_STAYS;
  const live = given.threads;
  // The page's minute, only while a card is greyed (minute-clock.ts): what his view lists is read at it.
  const minute = useMinuteNow(base.stays.size > 0);
  // News on a greyed card takes it out of the set in this render (ack-stay.ts settleStays).
  const m = useMemo(() => (base.stays.size && live ? settleStays(base, live, new Set(listedForHim(live, minute).map((t) => t.id))) : base), [base, live, minute]);
  if (m !== base) setHeld({ key, m });
  const latest = useRef(m);
  useLayoutEffect(() => { latest.current = m; });
  useEffect(() => {
    if (m.deadline === null) return;
    const deadline = m.deadline;
    return armDeadline(deadline, (late) => {
      // Told first, so the close motion plays their leaving as one (ack-stay-release.ts); seen late,
      // they are simply gone, never a motion half run.
      if (!late) noteReleased(releaseIds(latest.current));
      setHeld((h) => (h.m.deadline === deadline ? { key: h.key, m: NO_STAYS } : h));
    });
  }, [m.deadline]);

  const update = useLeanCallback(async (threadId: string, patch: OrgThreadPatch, card?: string, opts?: { quiet?: boolean }): Promise<boolean> => {
    const rows = drawStays(given.threads, latest.current) ?? [];
    const row = rows.find((t) => t.id === threadId);
    const stays = !!row && !opts?.quiet && patch.close !== 'dropped' && patchLeaves(patch, row, rows) === 'ack';
    if (stays) { focusOnward(threadId); setHeld((h) => ({ key: h.key, m: stayAcked(h.m, row, Date.now()) })); }
    const ok = await given.update(threadId, patch, stays ? undefined : card, opts);
    if (stays && !ok) setHeld((h) => ({ key: h.key, m: dropStay(h.m, threadId, true) }));
    return ok;
  }, [given.update, given.threads]);

  const state = useMemo<OrgThreadsState>(() => (on ? { ...given, threads: drawStays(given.threads, m), update } : given), [on, given, m, update]);
  const provide = (tree: ReactNode): ReactNode => (on ? <AckStayContext.Provider value={m}>{tree}</AckStayContext.Provider> : tree);
  return { state, provide, greyed: m };
}

/**
 * The focus in the card he greys (its Acknowledge is hidden, which would drop the focus to the page)
 * goes to the head of the next card he can act on in the list, else the last one before it, so the
 * keyboard goes on to the next card as his eyes do. Never scrolls.
 */
function focusOnward(threadId: string): void {
  if (typeof document === 'undefined') return;
  const card = document.activeElement?.closest<HTMLElement>(CARD_ROWS);
  if (!card || card.dataset.threadId !== threadId) return;
  const live = Array.from(card.closest('[data-testid=org-threads]')?.querySelectorAll<HTMLElement>(CARD_ROWS) ?? []).filter((c) => c !== card && !c.hasAttribute('data-ack-stay'));
  const next = live.find((c) => card.compareDocumentPosition(c) & Node.DOCUMENT_POSITION_FOLLOWING) ?? live.at(-1);
  next?.querySelector<HTMLElement>('[data-testid=org-thread-head]')?.focus({ preventScroll: true });
}

/**
 * What a greyed card's row carries: its look (thread-ack-stay.css: its controls take no pointer) and
 * when it leaves. It stays readable text (selected, copied, found in the page); AckStayLabel takes
 * its controls out of the keyboard's way. Nothing for any other card.
 */
export function ackStayAttrs(m: AckStays, threadId: string): { 'data-ack-stay'?: ''; 'data-ack-until'?: string } {
  return m.stays.has(threadId) ? { 'data-ack-stay': '', 'data-ack-until': String(m.deadline) } : {};
}

/** What he could act on in a card: none of it works while the card is greyed. */
const CONTROLS = 'a[href], button, input, select, textarea, summary, [contenteditable], [tabindex]';

/**
 * Its controls out of the keyboard's way and closed to a click while `card` is greyed (a click a
 * screen reader sends included), each put back as it was when it is not. The returned undo does it.
 */
function quietControls(card: HTMLElement): () => void {
  const was = new Map<HTMLElement, { tab: string | null; off: string | null }>();
  for (const el of Array.from(card.querySelectorAll<HTMLElement>(CONTROLS))) {
    if (el.closest('.thread-ack-stay-label')) continue;
    was.set(el, { tab: el.getAttribute('tabindex'), off: el.getAttribute('aria-disabled') });
    el.setAttribute('tabindex', '-1');
    el.setAttribute('aria-disabled', 'true');
  }
  const refuse = (e: Event) => {
    if (!(e.target instanceof Element) || !e.target.closest(CONTROLS)) return;
    e.preventDefault();
    e.stopPropagation();
  };
  card.addEventListener('click', refuse, true);
  return () => {
    card.removeEventListener('click', refuse, true);
    for (const [el, w] of was) {
      if (w.tab === null) el.removeAttribute('tabindex'); else el.setAttribute('tabindex', w.tab);
      if (w.off === null) el.removeAttribute('aria-disabled'); else el.setAttribute('aria-disabled', w.off);
    }
  };
}

/**
 * A greyed card's "Acknowledged", where its Acknowledge was: at the start of its row of controls
 * (hidden with its room kept), placed once when it greys; at the card's foot with no such row. A
 * screen reader hears it once, as a status. While it is drawn the card's controls take no focus and
 * no click (quietControls). Null for any other card.
 */
export function AckStayLabel({ m, threadId }: { m: AckStays; threadId: string }) {
  const on = m.stays.has(threadId);
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    const card = el?.parentElement;
    if (!el || !card) return;
    const row = card.querySelector<HTMLElement>(CONTROL_ROW);
    if (row) {
      // Centred on the row's first control (the Acknowledge it stands in for).
      const first = row.firstElementChild instanceof HTMLElement ? row.firstElementChild.offsetHeight : el.offsetHeight;
      el.style.top = `${row.offsetTop + Math.max(0, (first - el.offsetHeight) / 2)}px`;
      el.style.left = `${row.offsetLeft}px`;
      el.style.right = el.style.bottom = 'auto';
    }
    return quietControls(card);
  }, [on]);
  if (!on) return null;
  return <span ref={ref} className="thread-ack-stay-label" data-testid="thread-ack-stay-label" role="status">{ICON_CHECK}{ACK_WORD}</span>;
}

/** A card's row of controls: the node's own card's, a popped card's answer row. */
const CONTROL_ROW = ':scope > .org-thread-actions, :scope .ask-card-answer';
