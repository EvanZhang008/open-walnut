/**
 * A scroll that is his own act, done for him (a focus asked for by id, a group he opened, a card he
 * sent, a conversation opened at his message): every scroll keeper above the element is told first
 * (SCROLL_JUMP_EVENT), so it takes the jump as his and never undoes it (useScrollAnchor). The one
 * way the Threads list's code scrolls on his behalf (tests/web/scroll-jump-guard.test.ts).
 */
import { SCROLL_JUMP_EVENT } from './scroll-anchor';

export function jumpTo(el: Element, how: ScrollIntoViewOptions): void {
  el.dispatchEvent(new Event(SCROLL_JUMP_EVENT, { bubbles: true }));
  el.scrollIntoView?.(how);
}
