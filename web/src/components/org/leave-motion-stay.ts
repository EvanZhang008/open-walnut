/**
 * A card the NODE takes from where he reads it stays in its place for the stay he knows (experiment
 * threads_ack_stays with threads_close_motion; 2026-12-07, the user: a card went to Needs you under
 * his eyes as a striped grey box, looking acknowledged though nothing of his was): greyed the way his
 * own Acknowledge greys a card (thread-ack-stay.css), saying where it went, then the plain fade and
 * glide (close-motion.ts). Nothing he looks at moves at the change; its live copy enters its new group
 * by the feed rules (useFeedHold.ts).
 *
 *  - moved to another group (To review to Needs you, to In progress): "Moved to <the group's name>",
 *    the name a link that takes him to the card there;
 *  - merged into another thread: "Merged into <its title>", the title that link;
 *  - closed: "Closed".
 *
 * The run of the surface (leave-motion.ts) holds the very node React removed, as it does for a close;
 * here it is opened back to the keyboard and the pointer for its link alone, everything else in it
 * inert. Its clock is the stay's own (ACK_STAY_MS, stay-clock.ts armDeadline): the copy carries its
 * end (`data-ack-until`), seen late it goes at once. A surface says where a card went (WentOf); one
 * that cannot tell plays the plain leave at once.
 */
import { ACK_STAY_MS } from './ack-stay';
import { armDeadline } from './stay-clock';
import type { Ghost } from './leave-motion-run';
import { answersLeftByHimAt, leftByHimAt } from './leave-motion-parts';
import { releasedAt } from './ack-stay-release';

/** Where the node took a thread: the words, the name after them (a group's, a thread's title), and the way to the card there. */
/** `until`: the end of the stay his press on the card set (Date.now() ms), kept by its copy (holdInStay). */
/** `title`: the thread's title as the list holds it now (the copy's one line says it, D2). */
export interface Went { word: string; name?: string; show?: () => void; until?: number; title?: string }

/** Where a list's thread went from the group it was drawn in (`from`, null: no group); null: nothing to say, the plain leave plays. */
export type WentOf = (threadId: string, from: string | null) => Went | null;

/** The label of a copy that stays, and its link. */
export const STAY_WENT_TESTID = 'thread-stay-went';
export const STAY_WENT_LINK_TESTID = 'thread-stay-went-link';

/** The group the copy was drawn in (its section's `data-group`), else null. */
export function groupOfCopy(el: HTMLElement): string | null {
  return el.closest<HTMLElement>('section[data-group]')?.dataset.group ?? null;
}

/** "Moved to Needs you": the words, the name a link to the card there. */
function labelOf(doc: Document, went: Went): HTMLElement {
  const label = doc.createElement('span');
  label.className = 'thread-ack-stay-label is-start thread-stay-went';
  label.dataset.testid = STAY_WENT_TESTID;
  label.setAttribute('role', 'status');
  label.append(went.word);
  if (went.name) {
    label.append(' ');
    if (went.show) {
      const link = doc.createElement('button');
      link.type = 'button';
      // The shared link key (buttons.css .btn-link): on a phone it takes the family's 44 px target, drawn as before.
      link.className = 'btn btn-link thread-stay-went-link';
      link.dataset.testid = STAY_WENT_LINK_TESTID;
      link.textContent = went.name;
      link.addEventListener('click', () => went.show!());
      label.append(link);
    } else label.append(went.name);
  }
  return label;
}

/** Everything in `root` but the path to `keep` out of the keyboard's, the pointer's and a screen reader's way. */
function openPathTo(root: HTMLElement, keep: HTMLElement): void {
  root.inert = false;
  root.removeAttribute('aria-hidden');
  root.style.pointerEvents = '';
  for (let n: HTMLElement | null = keep; n && n !== root; n = n.parentElement) {
    for (const s of Array.from(n.parentElement?.children ?? [])) {
      if (s === n || !(s instanceof HTMLElement)) continue;
      s.inert = true;
      s.setAttribute('aria-hidden', 'true');
    }
  }
}

/**
 * Hold the copy `el` (its card `card`) greyed in place, saying where it went, until the stay's end:
 * `end(late)` then (late: seen past it, it goes at once). Returns the label and the stop of its clock.
 */
export function holdInStay(el: HTMLElement, card: HTMLElement, went: Went, end: (late: boolean) => void, now: number = Date.now()): { label: HTMLElement; stop: () => void } {
  const deadline = went.until !== undefined && went.until > now ? went.until : stayEndOf(card, now);
  card.setAttribute('data-ack-stay', '');
  card.setAttribute('data-ack-until', String(deadline));
  // The copy is a placeholder of where the card went, never its old content (the 2026-12-11 03:10Z
  // amendment, D2): one greyed line, the thread's live title and "Moved to <group>" with its link, at
  // that line's own height. What his press said on the card ("Followed up") goes with the old content.
  // The scroll anchor keeps what he looks at still as the card shrinks to it (useScrollAnchor.ts).
  const title = went.title ?? card.querySelector('.org-thread-title, .org-thread-folded-subject')?.textContent?.trim() ?? '';
  const label = labelOf(card.ownerDocument, went);
  const line = card.ownerDocument.createElement('div');
  line.className = 'thread-stay-went-line';
  if (title) {
    const t = card.ownerDocument.createElement('span');
    t.className = 'thread-stay-went-title';
    t.textContent = title;
    // Wrapped to two lines (thread-close-motion.css); one longer still is read whole on hover.
    t.title = title;
    line.append(t);
  }
  line.append(label);
  card.replaceChildren(line);
  card.classList.add('is-went-line');
  openPathTo(el, label);
  return { label, stop: armDeadline(deadline, end) };
}

/**
 * When the copy of `card` leaves: the end of the stay his press gave the card (its own `data-ack-until`,
 * or a greyed box's in it), so news moving a card he pressed never starts its clock again (2026-12-10 UI
 * review 1); a card he did not press stays ACK_STAY_MS from `now`. Pure but for the read of the DOM.
 */
export function stayEndOf(card: HTMLElement, now: number): number {
  const had = card.getAttribute('data-ack-until') ?? card.querySelector('[data-ack-until]')?.getAttribute('data-ack-until');
  const at = had ? Number(had) : NaN;
  return Number.isFinite(at) && at > now ? at : now + ACK_STAY_MS;
}

/** What a copy the node took says while it stays; null where the stays do not apply (a surface's run, his own leave, a swap, one answer). */
export function wentFor(g: Ghost, surface: boolean, went: WentOf | undefined): Went | null {
  return !surface && !g.own && !g.swap && !g.entry && went ? went(g.ids[0]!, groupOfCopy(g.el)) : null;
}

/**
 * A card the node moved out of group `from` whose copy will stay there saying so (wentFor's rule, read
 * before the motion runs: not his own leave, nor the release of his stay, and somewhere to name). The
 * list drops its older "Moved to" line for that card only (OrgThreadsByState; 2026-12-08 review R5): a
 * move with no stay keeps its line.
 */
export function staysForMove(id: string, from: string, went: WentOf | null): boolean {
  return !!went && leftByHimAt([id]) === null && answersLeftByHimAt([id]) === null && releasedAt([id]) === null && went(id, from) !== null;
}

/** Greyed in place, saying where it went, until the stay's end: then `end(late)`, once, unless its run took it meanwhile. */
export function stayInPlace(g: Ghost, went: Went, end: (late: boolean) => void): void {
  g.state = 'stay';
  const { label, stop } = holdInStay(g.el, g.card, went, (late) => { if (g.state === 'stay') end(late); });
  g.stops.push(stop);
  // A focus it held goes to its link: the keyboard keeps its place.
  if (g.focus && !g.typing) (label.querySelector('button') as HTMLElement | null)?.focus({ preventScroll: true });
}

/** A copy that stays is back where it stood: its thread drawn again (`drawn`) in the group it left (news moved it back). */
export function backInPlace(g: Ghost, drawn: readonly HTMLElement[]): boolean {
  const from = groupOfCopy(g.el);
  return drawn.some((el) => groupOfCopy(el) === from);
}
