/**
 * A message of the lighter card shows its ··· under a pointer or the focus (thread-light-card.css). Where nothing hovers, a phone, a press
 * on the message does: a mark on its element, one at a time, so no message keeps a state for it and none is drawn again.
 */
import type { MouseEvent } from 'react';

const ON = 'data-menu-on';
/** What has a press of its own. */
const ITS_OWN = 'a, button, input, textarea, [role="button"], [role="textbox"], summary';

export function showsMenu(e: MouseEvent<HTMLElement>): void {
  const el = e.currentTarget;
  if (!window.matchMedia?.('(hover: none)').matches || (e.target as Element).closest(ITS_OWN)) return;
  document.querySelectorAll(`[${ON}]`).forEach((x) => { if (x !== el) x.removeAttribute(ON); });
  el.toggleAttribute(ON);
}
