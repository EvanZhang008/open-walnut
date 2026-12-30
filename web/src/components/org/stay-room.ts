/**
 * Which cards whose minute is over have to wait, because the line he reads could not be held if they left (stay-minute.ts). The
 * line at the middle of a scroll box stays where it is by scrolling back what went above it, and no further than the top: near the
 * top of a list a card taken out above the line would pull that line up. What stands below the line may always go, and so may all of
 * a box that cannot scroll at all, where he could never scroll on. Reckoned for all that go in one look together: from the top down,
 * those that fit go, the rest wait.
 */
import { scrollBoxOf } from '@/utils/scroll-box';
import { CARD_ROWS } from './leave-motion-names';

const ROWS = `${CARD_ROWS}:not([data-copy]), [data-testid="org-thread-soon"], .thread-time-item`;
const topOf = (el: Element): number => el.getBoundingClientRect().top;

/** The px that go with `el`: its own, with the gap to what is drawn next in its place, or to what is before it when it is the last. */
function roomOf(el: Element): number {
  const r = el.getBoundingClientRect();
  for (let n = el.nextElementSibling; n; n = n.nextElementSibling) { const at = n.getBoundingClientRect(); if (at.height > 0 && at.top >= r.bottom - 1) return at.top - r.top; }
  for (let p = el.previousElementSibling; p; p = p.previousElementSibling) { const at = p.getBoundingClientRect(); if (at.height > 0 && at.bottom <= r.top + 1) return r.bottom - at.bottom; }
  return r.height;
}

/** The part of a list that goes when all its rows do (a group with its head), or null. */
function groupGone(el: Element, box: Element, goes: ReadonlyMap<Element, string>): Element | null {
  let group: Element | null = null;
  for (let p = el.parentElement; p && p !== box && !p.matches(`${ROWS}, [data-testid="org-threads"]`); p = p.parentElement) {
    if ([...p.querySelectorAll('li')].some((li) => !goes.has(li) && ![...goes.keys()].some((g) => g.contains(li)))) break;
    group = p;
  }
  return group;
}

/** What goes: the cards `ids`, and of cards that stay the boxes `[id, ack]`. `drawn`: where a card stands on the page. The ids of those that wait. */
export function waitForRoom({ ids, boxes }: { ids: readonly string[]; boxes: ReadonlyArray<readonly [string, string]> }, drawn: (id: string) => HTMLElement[]): ReadonlySet<string> {
  const goes = new Map<Element, string>();
  for (const id of ids) for (const card of drawn(id)) goes.set(card, id);
  for (const [id, ack] of boxes) if (!ids.includes(id)) for (const card of drawn(id)) for (const b of card.querySelectorAll<HTMLElement>('[data-ack-id]')) if (b.dataset.ackId === ack) goes.set(b, id);
  const wait = new Set<string>();
  for (const box of new Set([...goes.keys()].map((el) => scrollBoxOf(el as HTMLElement)))) {
    if (!box || box.scrollHeight <= box.clientHeight + 1) continue;
    const view = box.getBoundingClientRect(), middle = view.top + view.height / 2;
    const above = [...goes.keys()].filter((el) => scrollBoxOf(el as HTMLElement) === box && el.getBoundingClientRect().bottom <= middle).sort((a, b) => topOf(a) - topOf(b));
    // The line between two rows has none to be held by: the keeper then holds the first row whole in view, so what he sees above the line waits.
    const across = [...box.querySelectorAll(ROWS)].some((row) => { const r = row.getBoundingClientRect(); return r.height > 0 && r.top <= middle && r.bottom > middle; });
    const px = new Map(above.map((el) => [el, roomOf(el)] as const));
    // The head of a group goes with the last of its rows.
    for (const group of new Set(above.map((el) => groupGone(el, box, goes)))) {
      const own = group ? above.filter((el) => group.contains(el)) : [];
      if (own.length) { const last = own.at(-1)!; px.set(last, px.get(last)! + Math.max(0, roomOf(group!) - own.reduce((n, el) => n + roomOf(el), 0))); }
    }
    const need = new Map<string, number>();
    for (const el of above) need.set(goes.get(el)!, (need.get(goes.get(el)!) ?? 0) + (!across && el.getBoundingClientRect().bottom > view.top ? Infinity : px.get(el)!));
    let left = box.scrollTop + 0.5;
    for (const [id, n] of need) if (n <= left) left -= n; else wait.add(id);
  }
  return wait;
}
