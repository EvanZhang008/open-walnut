/**
 * The page-switch speed budget (src/core/usage-watch/client-budgets.ts `pageSwitch`): from the
 * click or key that moved the app to another page (Home, Org, Mail, ...) to the first frame that
 * shows the new page's own content, drawn.
 *
 * Why (2026-12-09, the user: "click new page take long time like from home to org itake liek 5s"):
 * the four budgets the page reported had no page switch, so his Mac could not say how long one took.
 *
 * Start: the last pointerdown or keydown on the page, when it came within START_WINDOW_MS before the
 * address changed (a move with no input of his, a redirect or a Back, starts at the move). End: the
 * new page's content is in the document (`readyFor`), then that frame drawn (client-budgets.ts until).
 */
import { useEffect, useRef } from 'react';
import { clientBudgets } from './client-budgets';
import { inputPressedAt } from './input-time';

const START_WINDOW_MS = 1_000;

let lastInputAt = 0;
let installed = false;

function installInputClock(): void {
  if (installed || typeof document === 'undefined') return;
  installed = true;
  const note = (e: Event) => { if (e.isTrusted) lastInputAt = inputPressedAt(e); };
  document.addEventListener('pointerdown', note, true);
  document.addEventListener('keydown', note, true);
}

/** The top-level page a path shows ('/' is Home, '/org?node=x' is Org). */
export function pageOf(pathname: string): string {
  const first = pathname.split('/').filter(Boolean)[0];
  return first ?? '';
}

/** What shows that the page's own content is in: Home's visible wrapper, Org's page, else any main content. */
export function readyFor(page: string): () => boolean {
  if (page === '') return () => !!document.querySelector('.main-page-wrapper:not(.main-page-wrapper-hidden)');
  if (page === 'org') return () => !!document.querySelector('[data-testid="org-page"]');
  return () => true;
}

/** Called once by App with the router's pathname: a move to another top-level page is measured. */
export function usePageSwitchLatency(pathname: string): void {
  const page = pageOf(pathname);
  const prev = useRef(page);
  useEffect(() => { installInputClock(); }, []);
  useEffect(() => {
    if (prev.current === page) return;
    prev.current = page;
    const now = performance.now();
    const startedAt = lastInputAt > 0 && now - lastInputAt <= START_WINDOW_MS ? lastInputAt : now;
    clientBudgets().until('pageSwitch', startedAt, readyFor(page));
  }, [page]);
}
