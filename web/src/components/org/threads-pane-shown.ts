/**
 * The Threads pane of a task beside its chat, when it is on screen (ThreadLinkOpener.tsx).
 *
 * A link to a thread whose task's Threads already show brings the card into view there and opens
 * nothing else. A pane in a column that is mounted but hidden (behind another column's full screen,
 * or kept while its page is away) is not one: asked there, the card came into view where nobody
 * could see it and nothing opened (2026-12-15, a walk on the deployed build: Enter on a link to
 * another task's thread opened nothing in 1 of 4 rounds). Such a pane is passed over, and the task
 * opens as for any other.
 *
 * Hidden three ways, each read as page find reads it (utils/page-find.ts): out of the layout
 * (display: none), by `visibility: hidden` (a full screen sheet whose page is away,
 * styles/fullscreen-tab.css), and Home while another page shows, which keeps `visibility: visible`
 * and is moved out of the window, so only its class tells (utils/home-away.ts).
 */
import { insideAwayHome } from '@/utils/home-away';

export function shownThreadsPane(node: string, doc: Document = document): Element | null {
  const sel = `[data-testid="session-threads-pane"][data-threads-node="${CSS.escape(node)}"]`;
  for (const el of Array.from(doc.querySelectorAll(sel))) if (isShown(el)) return el;
  return null;
}

type CheckVisibility = (opts?: { visibilityProperty?: boolean; checkVisibilityCSS?: boolean }) => boolean;

function isShown(el: Element): boolean {
  if (insideAwayHome(el)) return false;
  const check = (el as Element & { checkVisibility?: CheckVisibility }).checkVisibility;
  // checkVisibilityCSS: the same option's name in the engines that shipped it first.
  if (typeof check === 'function') return check.call(el, { visibilityProperty: true, checkVisibilityCSS: true });
  if (el.getClientRects().length === 0) return false;
  const view = el.ownerDocument?.defaultView;
  return typeof view?.getComputedStyle !== 'function' || view.getComputedStyle(el).visibility !== 'hidden';
}
