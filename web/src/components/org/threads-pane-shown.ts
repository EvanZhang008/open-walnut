/**
 * The Threads pane of a task beside its chat, when it is on screen (ThreadLinkOpener.tsx).
 *
 * A link to a thread whose task's Threads already show brings the card into view there and opens
 * nothing else. A pane in a column that is mounted but hidden (behind another column's full screen,
 * or kept while its page is away) is not one: asked there, the card came into view where nobody
 * could see it and nothing opened (2026-12-15, a walk on the deployed build: Enter on a link to
 * another task's thread opened nothing in 1 of 4 rounds). Such a pane is passed over, and the task
 * opens as for any other.
 */
export function shownThreadsPane(node: string, doc: Document = document): Element | null {
  const sel = `[data-testid="session-threads-pane"][data-threads-node="${CSS.escape(node)}"]`;
  for (const el of Array.from(doc.querySelectorAll(sel))) if (isShown(el)) return el;
  return null;
}

function isShown(el: Element): boolean {
  const check = (el as Element & { checkVisibility?: () => boolean }).checkVisibility;
  return typeof check === 'function' ? check.call(el) : el.getClientRects().length > 0;
}
