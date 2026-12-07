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
import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { listedForHim } from '@open-walnut/thread-view';
import { useExperimental } from '@/hooks/useExperimental';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { useMinuteNow } from '@/utils/minute-clock';
import { ICON_CHECK } from '@/components/common/Icons';
import type { OrgThread, OrgThreadPatch } from '@/api/org-threads';
import type { HeardBox, OrgThreadsState } from './useOrgThreads';
import { patchLeaves, type AckSeen } from './thread-left';
import { ACK_WORD } from './ack-box';
import { NO_STAYS, boxFollowed, boxGreyed, cardGreyed, drawStays, refusePress, releaseBoxes, releaseIds, settleStays, stayAcked, stayBoxes, type AckStays } from './ack-stay';
import { noteReleased } from './ack-stay-release';
import { CARD_ROWS, ENTRY_ROWS } from './leave-motion-parts';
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
  // What each box press named, by card: read only for the boxes still greyed there.
  const boxSeen = useRef(new Map<string, readonly AckSeen[]>());
  useEffect(() => {
    if (m.deadline === null) return;
    const deadline = m.deadline;
    return armDeadline(deadline, (late) => {
      // Told first, so the close motion plays their leaving as one (ack-stay-release.ts); seen late,
      // they are simply gone, never a motion half run.
      if (!late) noteReleased(releaseIds(latest.current), releaseBoxes(latest.current));
      setHeld((h) => (h.m.deadline === deadline ? { key: h.key, m: NO_STAYS } : h));
    });
  }, [m.deadline]);

  const update = useLeanCallback(async (threadId: string, patch: OrgThreadPatch, card?: string, opts?: { quiet?: boolean }): Promise<boolean> => {
    const rows = drawStays(given.threads, latest.current) ?? [];
    const row = rows.find((t) => t.id === threadId);
    // Whether it takes the card is read on the list as it stands (a box he read earlier is read there), never on its picture.
    const now = given.threads?.find((t) => t.id === threadId);
    // The boxes greyed on it count as read there too: a press whose write the list has not shown yet
    // (two in one frame) still makes his last box the card's whole Acknowledge; one read already is skipped.
    const seen = patch.ack_answers ?? [];
    const stay = latest.current.stays.get(threadId);
    const before = stay && !stay.whole && seen.length ? (boxSeen.current.get(threadId) ?? []).filter((s) => stay.boxes.has(s.id)) : [];
    const all = [...before, ...seen];
    const judged = before.length ? { ...patch, ack_answers: all } : patch;
    const how = row && now && !opts?.quiet && patch.close !== 'dropped' ? patchLeaves(judged, now, given.threads ?? undefined) : undefined;
    // His Acknowledge of the card (it greys whole), or of boxes that leave it while it stays for him (they grey in it).
    const whole = how === 'ack';
    const boxes = row && how === null && !opts?.quiet && seen.length ? seen.map((a) => a.id) : undefined;
    if (whole || boxes) {
      focusOnward(threadId, whole ? CARD_ROWS : ENTRY_ROWS);
      if (boxes) boxSeen.current.set(threadId, all);
      else boxSeen.current.delete(threadId);
      setHeld((h) => ({ key: h.key, m: whole ? stayAcked(h.m, row!, Date.now()) : stayBoxes(h.m, row!, boxes!, Date.now()) }));
    }
    const ok = await given.update(threadId, patch, whole || boxes ? undefined : card, opts);
    if ((whole || boxes) && !ok) setHeld((h) => ({ key: h.key, m: refusePress(h.m, threadId, boxes) }));
    return ok;
  }, [given.update, given.threads]);

  // His Follow up from one box's own field (threads_box_input): that box greys with "Followed up" as
  // its Acknowledge would grey it (the card whole when it was its last box), one timer, one release.
  const heard = useLeanCallback((threadId: string, saved?: OrgThread, words?: string, box?: HeardBox): void => {
    const seen = box?.seen;
    const row = seen ? (drawStays(given.threads, latest.current) ?? []).find((t) => t.id === threadId) : undefined;
    const now = given.threads?.find((t) => t.id === threadId);
    if (seen && row && now) {
      // The boxes greyed on it count as read there too, as for his Acknowledge (update above).
      const stay = latest.current.stays.get(threadId);
      const before = stay && !stay.whole ? (boxSeen.current.get(threadId) ?? []).filter((s) => stay.boxes.has(s.id)) : [];
      const whole = patchLeaves({ ack_answers: [...before, seen] }, now, given.threads ?? undefined) === 'ack';
      // Never onward to a button (focusOnward is his Acknowledge's): a second Enter would acknowledge a box he may not have read.
      focusAfterWords(threadId);
      if (whole) boxSeen.current.delete(threadId);
      else boxSeen.current.set(threadId, [...before, seen]);
      setHeld((h) => ({ key: h.key, m: whole ? stayAcked(h.m, row, Date.now()) : stayBoxes(h.m, row, [seen.id], Date.now(), true) }));
    }
    given.heard(threadId, saved, words, box);
  }, [given.heard, given.threads]);

  const state = useMemo<OrgThreadsState>(() => (on ? { ...given, threads: drawStays(given.threads, m), update, heard } : given), [on, given, m, update, heard]);
  const provide = (tree: ReactNode): ReactNode => (on ? <AckStayContext.Provider value={m}>{tree}</AckStayContext.Provider> : tree);
  return { state, provide, greyed: m };
}

/**
 * The focus in the card or box he greys (its Acknowledge is hidden, which would drop the focus to the
 * page) goes on as his eyes do: from a box, to the next Acknowledge of a box still live in the same
 * card (else the one before it); else to the head of the next card he can act on in the list, else
 * the last one before it. Never scrolls. `rows`: what he greys.
 */
function focusOnward(threadId: string, rows: string): void {
  if (typeof document === 'undefined') return;
  const pressed = document.activeElement?.closest<HTMLElement>(rows);
  if (!pressed) return;
  const card = pressed.closest<HTMLElement>(CARD_ROWS);
  if (!card || card.dataset.threadId !== threadId) return;
  if (pressed !== card) {
    const keys = Array.from(card.querySelectorAll<HTMLElement>(BOX_KEYS)).filter((k) => !pressed.contains(k) && !k.closest('[data-ack-stay-box]'));
    const key = keys.find((k) => pressed.compareDocumentPosition(k) & Node.DOCUMENT_POSITION_FOLLOWING) ?? keys.at(-1);
    if (key) { key.focus({ preventScroll: true }); return; }
  }
  const live = Array.from(card.closest('[data-testid=org-threads]')?.querySelectorAll<HTMLElement>(CARD_ROWS) ?? []).filter((c) => c !== card && !c.hasAttribute('data-ack-stay'));
  const next = live.find((c) => card.compareDocumentPosition(c) & Node.DOCUMENT_POSITION_FOLLOWING) ?? live.at(-1);
  next?.querySelector<HTMLElement>('[data-testid=org-thread-head]')?.focus({ preventScroll: true });
}

/** A box's own Follow up field (thread-card-answer.tsx FollowUp with a box). */
const BOX_FIELDS = '[data-testid="org-thread-box-follow-input"]';

/**
 * Which of a card's live box fields takes the focus after his words from the box `typedKey`: the
 * field of a box no key in `before` names (his new question's box, the newest), else his own box's
 * while it still takes words, else none, never another box's (he would type into that box). Pure.
 */
export function fieldAfterWords<F>(live: readonly F[], keyOf: (f: F) => string, before: ReadonlySet<string>, typedKey: string): F | null {
  return live.filter((f) => !before.has(keyOf(f))).at(-1) ?? live.find((f) => keyOf(f) === typedKey) ?? null;
}

/** A box of a card, by its key (thread-card-boxes.tsx CardBoxRow `data-entry`). */
const BOX_ROW = '[data-testid="org-thread-entry"]';

/**
 * After his words from one box's own field (threads_box_input) the focus stays in a text field, never
 * on a button a second Enter or Space would press, and never in another box's field (he would type
 * into that box): his new question's box, the box no key of the card had when he sent; else the box
 * he typed in while it takes words still (his words joined its waiting question); else nowhere. A box
 * not drawn yet (a slow answer, the server's record taking the place of the drawn one) is waited for
 * while nothing else holds the focus, for KEEP_FIELD_MS. Never scrolls.
 */
function focusAfterWords(threadId: string): void {
  if (typeof document === 'undefined' || typeof requestAnimationFrame === 'undefined' || typeof MutationObserver === 'undefined') return;
  const typed = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const from = typed?.closest<HTMLElement>(CARD_ROWS);
  if (!typed || !from || from.dataset.threadId !== threadId) return;
  const list = from.closest<HTMLElement>('[data-testid=org-threads]') ?? document.body;
  const keyOf = (el: Element) => el.closest<HTMLElement>(BOX_ROW)?.dataset.entry ?? '';
  const before = new Set(Array.from(from.querySelectorAll<HTMLElement>(BOX_ROW)).map((b) => b.dataset.entry ?? ''));
  const typedKey = keyOf(typed);
  const cardNow = () => (from.isConnected ? from : list.querySelector<HTMLElement>(`${CARD_ROWS}[data-thread-id="${threadId}"]:not([data-copy])`));
  let mine: HTMLElement | null = null;
  // Where the focus may be while this still places it: nowhere, a group's head (OrgThreadsByState
  // keepFocusHome took it from a field that went), the field he typed in, or the one placed here.
  const ours = (a: Element | null) => !a || a === document.body || a === typed || a === mine || a.matches('[data-testid="org-thread-group-head"]') || !!a.closest('[data-ack-stay-box], [data-ack-stay], [inert]');
  let frame = 0;
  const place = () => {
    frame = 0;
    const active = document.activeElement;
    if (!ours(active)) { stop(); return; }
    const card = cardNow();
    const live = Array.from(card?.querySelectorAll<HTMLElement>(BOX_FIELDS) ?? []).filter((f) => !f.closest('[data-ack-stay-box], [data-ack-stay], [inert]'));
    const target = fieldAfterWords(live, keyOf, before, typedKey);
    if (target) {
      if (active !== target) target.focus({ preventScroll: true });
      mine = target;
    } else if (active instanceof HTMLElement && active !== document.body && card?.contains(active)) active.blur();
  };
  const observer = new MutationObserver(() => { if (!frame) frame = requestAnimationFrame(place); });
  const timer = setTimeout(() => stop(), KEEP_FIELD_MS);
  function stop() { observer.disconnect(); clearTimeout(timer); if (frame) cancelAnimationFrame(frame); frame = 0; }
  observer.observe(list, { childList: true, subtree: true, attributes: true, attributeFilter: ['inert', 'data-ack-stay', 'data-ack-stay-box'] });
  requestAnimationFrame(() => { frame = requestAnimationFrame(place); });
}
/** How long after his words the focus follows his new box's field when it is drawn anew. */
const KEEP_FIELD_MS = 3000;

/**
 * What a greyed card's row carries: its look (thread-ack-stay.css: its controls take no pointer) and
 * when it leaves. It stays readable text (selected, copied, found in the page); AckStayLabel takes
 * its controls out of the keyboard's way. Nothing for any other card.
 */
export function ackStayAttrs(m: AckStays, threadId: string): { 'data-ack-stay'?: ''; 'data-ack-until'?: string } {
  return cardGreyed(m, threadId) ? { 'data-ack-stay': '', 'data-ack-until': String(m.deadline) } : {};
}

/**
 * A box of a card (an answer with its own Acknowledge) he acknowledged while the card stays for him:
 * what its row carries (the look of a greyed card, thread-ack-stay.css), and its "Acknowledged"
 * where its Acknowledge was. Nothing for any other box, nor for a box of a card greyed whole.
 */
export function useBoxStay(threadId: string, ackId: string | undefined): { attrs: { 'data-ack-stay-box'?: ''; 'data-ack-until'?: string }; label: ReactNode; on: boolean } {
  const m = useContext(AckStayContext);
  const on = boxGreyed(m, threadId, ackId);
  // Read by his Follow up from its own field, not its Acknowledge: it says so.
  const word = boxFollowed(m, threadId, ackId) ? FOLLOWED_WORD : ACK_WORD;
  return {
    attrs: on ? { 'data-ack-stay-box': '', 'data-ack-until': String(m.deadline) } : {},
    label: <StayLabel on={on} scope={ENTRY_ROWS} place="end" word={word} />,
    on,
  };
}

/** A greyed box his Follow up from its own field read (threads_box_input). */
export const FOLLOWED_WORD = 'Followed up';

/** The card `threadId` is greyed whole (threads_ack_stays): its boxes' own fields take no input. */
export function useCardGreyed(threadId: string): boolean {
  return cardGreyed(useContext(AckStayContext), threadId);
}

/** A box's own Acknowledge. */
const BOX_KEYS = '[data-testid="org-thread-entry-ack"]';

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
 * A greyed card's "Acknowledged", drawn first in its row of controls (hidden with its room kept), at
 * the row's start. A screen reader hears it once, as a status. While it is drawn the card's controls
 * take no focus and no click (quietControls). Null for any other card.
 */
export function AckStayLabel({ m, threadId }: { m: AckStays; threadId: string }) {
  return <StayLabel on={cardGreyed(m, threadId)} scope={CARD_ROWS} place="start" />;
}

/**
 * "Acknowledged" while `on`, drawn in the row of controls it stands in for (a card's, or a box's
 * foot where its Acknowledge is) and placed there by the layout (thread-ack-stay.css: at the row's
 * start, or at its end over the hidden Acknowledge), so it moves with the row when the list is
 * resized. The controls of the card or box around it (`scope`) take no focus and no click meanwhile.
 */
function StayLabel({ on, scope, place, word = ACK_WORD }: { on: boolean; scope: string; place: 'start' | 'end'; word?: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const host = ref.current?.closest<HTMLElement>(scope);
    return host ? quietControls(host) : undefined;
  }, [on, scope]);
  if (!on) return null;
  return <span ref={ref} className={`thread-ack-stay-label is-${place}`} data-testid="thread-ack-stay-label" role="status">{ICON_CHECK}{word}</span>;
}

/** A box row's "Acknowledged", for the place of its Acknowledge further in (BoxStaySlot). */
export const BoxStayLabelContext = createContext<ReactNode>(null);

/** Where a box row's Acknowledge is drawn: its "Acknowledged" while the row is greyed (useBoxStay). */
export function BoxStaySlot() {
  return <>{useContext(BoxStayLabelContext)}</>;
}


