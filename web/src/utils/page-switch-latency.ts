/**
 * The page-switch speed budget (src/core/usage-watch/client-budgets.ts `pageSwitch`): from the
 * click or key that moved the app to another page (Home, Org, Notes, Settings, ...) to the first
 * frame that shows the new page, drawn.
 *
 * Why (2026-12-09, the user: "click new page take long time like from home to org itake liek 5s";
 * 2026-12-10: "I want instant ... 0.3 second below", "every page just go there first"): the page
 * must show at once and fill in after. A switch over the budget writes one line with where its
 * time went (client-budgets.ts UntilStages): from and to, the commit (the click to the commit that
 * put the new page in), present (its root in the document), paint (that frame drawn), and filled
 * (the frame nothing in the page is loading any more, `aria-busy`, drawn) with the longest frame
 * between, so a page that came at once and then held the main thread says so too.
 *
 * Start: the press or key that moved the address to the new page (seen once its handlers ran: the
 * address moves in the click itself, and the page comes later, in a transition), however long the
 * render took (2026-12-10: a 1 s switch on the Mac read 82 ms, its commit more than a second after
 * the click). A Back or Forward starts at its own time, or at the press it came with. Else the last
 * press made on the page shown, if within LAST_INPUT_MS (a move made by code in that press). A move
 * with no input of his (a notification, a redirect) starts at the commit. A switch whose page never
 * drew before the next one: carried on when the next has no press of its own (a route that only
 * redirects: one switch, from its start), else left (he went on before it came), and a wait over
 * the budget is kept as its time.
 */
import { useEffect, useLayoutEffect, useRef } from 'react';
import { clientBudgets, type UntilMeasure } from './client-budgets';
import { inputPressedAt } from './input-time';
import { isHomePath } from './home-path';
import { routeOf } from './page-shape';

/** How recent the last press must be to start a switch it did not visibly move. */
const LAST_INPUT_MS = 1_000;
/** A Back or Forward this soon after a press came from it (a mouse's back button, a key). */
const POP_FROM_PRESS_MS = 100;
/** A move whose page has not come by now is no switch's start (the measure gives up then too). */
const MOVE_KEPT_MS = 10_000;

/** A press, and the page that was on screen when it was made. */
export interface Input { at: number; shown: string }
/** A move of the address to another page (`to`), and when the press (or Back) that made it began. */
export interface Move { at: number; to: string }

/** The page on screen: the last one a switch committed. */
let shownPage: string | null = null;
let lastInput: Input | null = null;
/** When the last trusted click or key was dispatched (a Back made in its handler comes after it). */
let lastActAt = -Infinity;
/** Moves not yet committed, oldest first (a second click while the first page renders). */
let moves: Move[] = [];
let installed = false;

const addressPage = () => pageOf(window.location.pathname);

/** A key typed into a field with no modifier: words, not a move (no timer for each key typed). */
function typing(e: Event): boolean {
  if (!(e instanceof KeyboardEvent) || e.metaKey || e.ctrlKey || e.altKey || e.key.length !== 1) return false;
  const t = e.target as HTMLElement | null;
  return !!t && (t.isContentEditable || t.tagName === 'INPUT' || t.tagName === 'TEXTAREA');
}

function installInputClock(): void {
  if (installed || typeof document === 'undefined') return;
  installed = true;
  const note = (e: Event) => { if (e.isTrusted) lastInput = { at: inputPressedAt(e), shown: shownPage ?? addressPage() }; };
  // From before any handler of it to after all of them (the page's own, and the window's shortcuts:
  // KeyboardCommandsHost): did it move the address to another page not yet on screen?
  const watch = (e: Event) => {
    const input = lastInput;
    if (!e.isTrusted || !input || typing(e)) return;
    lastActAt = inputPressedAt(e);
    const from = addressPage();
    setTimeout(() => {
      const to = addressPage();
      if (to !== from) addMove({ at: input.at, to });
    }, 0);
  };
  document.addEventListener('pointerdown', note, true);
  document.addEventListener('keydown', note, true);
  document.addEventListener('click', watch, true);
  document.addEventListener('keydown', watch, true);
  window.addEventListener('popstate', (e) => {
    const at = inputPressedAt(e);
    // A Back made by a click's or a key's handler (navigate(-1)), or by the browser's own key.
    const fromPress = lastInput && at >= lastActAt && at - lastActAt <= POP_FROM_PRESS_MS;
    addMove({ at: fromPress ? lastInput!.at : at, to: addressPage() });
  });
}

/** A move to the page already on screen (he went back before the other came) voids those pending. */
function addMove(move: Move): void {
  if (move.to === shownPage) { moves = []; return; }
  moves = [...moves.filter((m) => move.at - m.at <= MOVE_KEPT_MS).slice(-3), move];
}

/** The top-level page a path shows ('' is Home, also on the paths that only lead there; '/org?node=x' is Org). */
export function pageOf(pathname: string): string {
  if (isHomePath(pathname)) return '';
  const first = pathname.split('/').filter(Boolean)[0];
  return first ?? '';
}

/**
 * A switch's `from` and `to` on its over-budget line: the page's name when it is one of the app's
 * (page-shape.ts ROUTES), `home`, else `other`. A path's first part is whatever was typed or linked
 * (`/<anything>` reaches the catch-all), so it is never written as it is.
 */
export function switchData(from: string, to: string): { from: string; to: string } {
  return { from: routeOf(`/${from}`), to: routeOf(`/${to}`) };
}

/** The page's own box: Home's wrapper on show, else the routed page's (App.tsx `.app-routed-page`). */
function rootOf(page: string): Element | null {
  if (page === '') return document.querySelector('.main-page-wrapper:not(.main-page-wrapper-hidden)');
  return document.querySelector('main.main-content .app-routed-page > *');
}

/** What shows that the page is there: its box is in the document, and is not itself a loading state
 *  (a page-wide LoadingState is not the page). */
export function readyFor(page: string): () => boolean {
  return () => {
    const root = rootOf(page);
    return !!root && root.getAttribute('aria-busy') !== 'true';
  };
}

/** What shows that it is complete: nothing in it says it is loading (`aria-busy`, LoadingState; a
 *  busy button, a save under way, is not the page loading). Work a page shows under way (a mail
 *  group's bulk run) reads as not filled too: its switch logs "filled late", never "over budget". */
export function filledFor(page: string): () => boolean {
  return () => {
    const root = rootOf(page);
    return !!root && !root.querySelector('[aria-busy="true"]:not(button, fieldset, input, select, textarea)');
  };
}

/**
 * The start of a switch from `from` to `to`, committed at `now`, and the moves left: the latest move
 * to `to` within MOVE_KEPT_MS (it and every older one are used up), else the last press made on
 * `from` within LAST_INPUT_MS, else the commit (`pressed` false: no input of his started it).
 */
export function switchStart(pending: readonly Move[], last: Input | null, from: string, to: string, now: number): { at: number; pressed: boolean; moves: Move[] } {
  const kept = pending.filter((m) => m.at <= now && now - m.at <= MOVE_KEPT_MS);
  let hit = -1;
  for (let i = kept.length - 1; i >= 0; i--) if (kept[i]!.to === to) { hit = i; break; }
  if (hit >= 0) return { at: kept[hit]!.at, pressed: true, moves: kept.slice(hit + 1) };
  if (last && last.shown === from && last.at <= now && now - last.at <= LAST_INPUT_MS) return { at: last.at, pressed: true, moves: kept };
  return { at: now, pressed: false, moves: kept };
}

/** A switch whose page has not drawn yet: where it started, and from which page. */
export interface Waiting { from: string; at: number }

/**
 * What a switch to `to` (from `from`, started as `start` says) does with the one before it, if that
 * one still waits for its page: with no press of its own, the same switch carried on (the page
 * before only redirected), measured from the earlier start unless it came back where it began;
 * with one, the earlier switch was left before it drew (`left`).
 */
export function joinSwitch(waiting: Waiting | null, start: { at: number; pressed: boolean }, from: string, to: string): { from: string; at: number; measure: boolean; left: boolean } {
  if (!waiting) return { from, at: start.at, measure: true, left: false };
  if (!start.pressed) return { from: waiting.from, at: Math.min(waiting.at, start.at), measure: waiting.from !== to, left: false };
  return { from, at: start.at, measure: true, left: true };
}

/** The last switch measured: its start, its page before, its commit and its measure. */
let last: (Waiting & { committed: number; measure: UntilMeasure }) | null = null;

/** A move of the address to another page than the one shown, not committed yet (kept MOVE_KEPT_MS). */
export function movePending(pending: readonly Move[], shown: string | null, now: number): boolean {
  return pending.some((m) => m.to !== shown && m.at <= now && now - m.at <= MOVE_KEPT_MS);
}

/** A switch's move not committed yet, now (press-served.ts holds the press that made it on). */
export function switchMoving(now = performance.now()): boolean {
  return movePending(moves, shownPage, now);
}

/** When the press began that made the newest of `pending` not committed yet (movePending); else null.
 *  The newest, not the oldest: a move left pending to a page that never showed (a link the router sent
 *  on elsewhere) stays up to MOVE_KEPT_MS, and the bound counted from it would end a later switch's
 *  hold as it starts. */
export function newestMoveAt(pending: readonly Move[], shown: string | null, now: number): number | null {
  let at: number | null = null;
  for (const m of pending) if (movePending([m], shown, now) && (at === null || m.at > at)) at = m.at;
  return at;
}

/** When the press began that made the newest move not committed yet, now; else null
 *  (press-served.ts switchInFlight bounds its hold from it). */
export function switchMovedAt(now = performance.now()): number | null {
  return newestMoveAt(moves, shownPage, now);
}

/** When the last switch was committed, while its page is not drawn yet; else null
 *  (press-served.ts holds background passes from that commit until the page is drawn). */
export function switchCommittedAt(): number | null {
  return last?.measure.waiting() ? last.committed : null;
}

/** Called once by App with the router's pathname: a move to another top-level page is measured. */
export function usePageSwitchLatency(pathname: string): void {
  const page = pageOf(pathname);
  const prev = useRef(page);
  useEffect(() => { installInputClock(); }, []);
  // In the commit that put the new page on the DOM: a layout effect runs before it is drawn.
  useLayoutEffect(() => {
    shownPage = page;
    if (prev.current === page) return;
    const from = prev.current;
    prev.current = page;
    const now = performance.now();
    const start = switchStart(moves, lastInput, from, page, now);
    moves = start.moves;
    const before = last;
    last = null;
    const waiting = before?.measure.waiting() ? before : null;
    const plan = joinSwitch(waiting, start, from, page);
    // The one before stops here: drawn, its note now; still waiting, left or carried on in this one.
    before?.measure.stop(plan.left);
    if (!plan.measure) return;
    const measure = clientBudgets().until('pageSwitch', plan.at, readyFor(page), {
      data: switchData(plan.from, page),
      committed: now,
      // Home stays mounted behind the other pages: it is complete as it shows (and a busy element
      // of one of its chats would hold a look over all of it every frame).
      ...(page === '' ? {} : { filled: filledFor(page) }),
    });
    last = { from: plan.from, at: plan.at, committed: now, measure };
  }, [page]);
}
