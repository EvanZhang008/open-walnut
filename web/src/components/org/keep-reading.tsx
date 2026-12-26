/**
 * What he reads in a card stays where it is when the card changes above it: another task's longer line makes
 * the pinned head taller, a box comes in above (2026-12-23: a new line on a long card moved his words 19 px on
 * a phone). The list's own keeper holds whole cards, by their tops; this holds the line he reads. Its top is read
 * just before the page changes and put back in the same commit, so nothing is drawn moved. Only while the card's
 * own top is above his view, and never for his own act (ownMove, sent-on.ts, pressedSince): it has its own holds (useAckStay.tsx).
 */
import { Component, type RefObject } from 'react';
import type { OrgThread } from '@/api/org-threads';
import { ownMove } from '@/api/own-thread-writes';
import { keepAt, placeInList, scrollerOf, type Place } from '@/hooks/scroll-jump';
import type { Stay } from './ack-stay';
import { sentOnSince } from './sent-on';

/** `t`: the thread. `stay`: what his presses greyed of its card. `head`: its card's head. `says`: everything above his words that can change their place; with none of it new, nothing is read. */
interface Props { t: OrgThread; head: RefObject<HTMLElement | null>; says: readonly unknown[]; stay: Stay | undefined }
/** The line he reads and the box it is in; a box may be drawn anew (a decision taken back is a plain one), so the line is also known by its words. */
interface Held { card: Element; box: Element; line: { el: Element; at: Place } | null; at: Place }

/**
 * He greyed the card or more of it since `was`: known by the grey, as that is drawn before his write is sent (ownMove). His
 * Acknowledge of the last answer turned the card's word, and the line he read was put back by a height that came back in the
 * same draw (2026-12-26: 64 px at 390 px). A card another's write took (`gone`), or a grey that ends with news, is no press. Pure.
 */
export const pressedSince = (was: Stay | undefined, now: Stay | undefined): boolean =>
  !!now && !now.gone && (!was || (now.whole && !was.whole) || [...now.boxes].some((b) => !was.boxes.has(b)));

/** A line of words: what is held, when one is there. */
const LINES = 'p, li:not([data-entry]), h1, h2, h3, h4, h5, h6, pre, tr';

/** What of a card lies across the middle of what he sees of it. */
function readNow(head: HTMLElement): Held | null {
  const card = head.parentElement;
  const view = scrollerOf(head)?.getBoundingClientRect();
  if (!card || !view || card.getBoundingClientRect().top >= view.top - 1) return null;
  const middle = (Math.max(view.top, 0) + Math.min(view.bottom, window.innerHeight)) / 2;
  const across = (all: Iterable<Element>): { el: Element; at: Place } | null => {
    for (const el of all) { const r = el.getBoundingClientRect(); if (r.height > 0 && r.top <= middle && r.bottom >= middle) return { el, at: placeInList(el, r.top) }; }
    return null;
  };
  const box = across(card.querySelectorAll('[data-entry]'));
  return box && { card, box: box.el, at: box.at, line: across(box.el.querySelectorAll(LINES)) };
}

/** Where that stands now: the line itself, the same words drawn anew, else its box. */
function heldNow({ card, box, line, at }: Held): { el: Element; at: Place } | null {
  if (line?.el.isConnected) return line;
  const words = line?.el.textContent?.trim();
  const anew = words ? [...card.querySelectorAll(line!.el.tagName)].find((x) => x.textContent?.trim() === words) : undefined;
  return anew ? { el: anew, at: line!.at } : box.isConnected ? { el: box, at } : null;
}

export class KeepReading extends Component<Props> {
  override getSnapshotBeforeUpdate(was: Props): Held | null {
    const { t, head, says, stay } = this.props;
    return head.current && says.some((s, i) => s !== was.says[i]) && !ownMove(t.id) && !sentOnSince(was.t, t) && !pressedSince(was.stay, stay) ? readNow(head.current) : null;
  }

  override componentDidUpdate(_was: Props, _state: unknown, was: Held | null): void {
    const held = was && heldNow(was);
    if (held) keepAt(held.el, held.at);
  }

  override render() { return null; }
}
