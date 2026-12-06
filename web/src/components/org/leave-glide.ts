/**
 * The glide of what follows a card that left the flow (leave-motion.ts): each follower is drawn
 * where it was and moves to its place with transform only (FLIP).
 *
 * Most followers only move (the cards below it in a list). A follower that takes the room in
 * itself (the chat under the card above it, a box that scrolls by itself) has content that may move
 * apart from its edges: the browser keeps a chat read at its end where it was while its edge moves
 * up, and under a floating top the box stays put while its own padding gives the room back. Such a
 * follower is drawn with its content where it was and its edges where they were, and both glide to
 * their places on the same curve (translate for the content, a clip for the edges): its room is
 * given back by the glide, and its words never jump.
 */
import { glideMs, GLIDE_EASE } from './close-motion';

/** Where a follower stood before the card left the flow, and a point of its content. */
export interface Spot { top: number; bottom: number; probe: Element | null; probeTop: number }

/** A follower that may grow into the room: its content needs a point of its own to be read by. */
function grows(el: HTMLElement): boolean {
  const cs = getComputedStyle(el);
  return cs.overflowY === 'auto' || cs.overflowY === 'scroll' || (parseFloat(cs.flexGrow) || 0) > 0;
}

/** It moves with the content it is in: nothing between it and `el` is stuck to a place (sticky, fixed, absolute). */
function scrollsWith(hit: Element, el: HTMLElement): boolean {
  for (let n: Element | null = hit; n && n !== el; n = n.parentElement) {
    if (/sticky|fixed|absolute/.test(getComputedStyle(n).position)) return false;
  }
  return true;
}

/**
 * A point of its content: its first child in the flow that is drawn (it moves with the content: with
 * its scroll and with the padding a floating top keeps), else what is drawn at a few points of the
 * part in view.
 */
function probeOf(el: HTMLElement, r: DOMRect): Element | null {
  for (const c of Array.from(el.children)) {
    if (c.getClientRects().length && c.getBoundingClientRect().height > 0 && scrollsWith(c, el)) return c;
  }
  const top = Math.max(r.top, 0);
  const bottom = Math.min(r.bottom, window.innerHeight);
  if (bottom - top < 8 || r.width < 8) return null;
  const xs = [r.left + r.width / 2, r.left + Math.min(48, r.width / 4)].map((x) => Math.min(Math.max(x, 0), window.innerWidth - 1));
  for (const at of [0.9, 0.7, 0.5, 0.3, 0.1]) {
    for (const x of xs) {
      const hit = document.elementFromPoint(x, top + (bottom - top) * at);
      if (hit && hit !== el && el.contains(hit) && scrollsWith(hit, el)) return hit;
    }
  }
  return null;
}

export function spotsOf(followers: readonly HTMLElement[]): Spot[] {
  return followers.map((f) => {
    const r = f.getBoundingClientRect();
    const probe = grows(f) ? probeOf(f, r) : null;
    return { top: r.top, bottom: r.bottom, probe, probeTop: probe ? probe.getBoundingClientRect().top : 0 };
  });
}

/**
 * The rows above a card, nearest first, as they start to come down (their glides stopped: each is at
 * its place). One drawn over the row below it, out of the view above (it went with the scroll of a
 * close before while that row waited for its glide), starts right above that row as their places
 * stand, so they come down in their order (2026-12-06: two closes 230 ms apart drew one 18 px over
 * the other as they came into view).
 */
export function inOrder(spots: Spot[], rows: readonly HTMLElement[], viewTop: number): void {
  for (let i = 1; i < rows.length; i++) {
    const s = spots[i]!;
    const lift = s.top - (spots[i - 1]!.top - (rows[i - 1]!.getBoundingClientRect().top - rows[i]!.getBoundingClientRect().top));
    if (lift > 0.5 && s.bottom <= viewTop) spots[i] = { ...s, top: s.top - lift, bottom: s.bottom - lift, probeTop: s.probeTop - lift };
  }
}

/** A follower's glide: from where it stood (its first keyframe) to its place, and how long. */
export interface Glide { frames: Keyframe[]; ms: number }

/** The follower's glide from where it stood (`was`) to its place: null when it did not move. */
export function glideOf(f: HTMLElement, was: Spot): Glide | null {
  const r = f.getBoundingClientRect();
  const edge = was.top - r.top;
  const sameSize = Math.abs((was.bottom - was.top) - (r.bottom - r.top)) < 0.5;
  // Its content moved this much (0: the browser kept it in place; with its box when no point of it was read).
  const probe = was.probe && was.probe.isConnected && f.contains(was.probe) ? was.probe : null;
  const content = probe ? was.probeTop - probe.getBoundingClientRect().top : edge;
  if (sameSize && Math.abs(content - edge) < 0.5) {
    if (Math.abs(edge) < 0.5) return null;
    return { frames: [{ translate: `0 ${edge}px` }, { translate: '0 0' }], ms: glideMs(edge) };
  }
  // Drawn with its content where it was, its edges clipped to where they were (a box the room went
  // into, or whose own padding gave it back under a floating top).
  const clipTop = Math.max(0, was.top - (r.top + content));
  const clipBottom = Math.max(0, r.bottom + content - was.bottom);
  if (Math.abs(content) < 0.5 && clipTop < 0.5 && clipBottom < 0.5) return null;
  const far = Math.max(Math.abs(content), clipTop, clipBottom);
  return {
    frames: [
      { translate: `0 ${content}px`, clipPath: `inset(${clipTop}px 0 ${clipBottom}px 0)` },
      { translate: '0 0', clipPath: 'inset(0px 0 0px 0)' },
    ],
    ms: glideMs(far),
  };
}

/** The glide, played now. */
export function playGlide(f: HTMLElement, glide: Glide): Animation {
  return f.animate(glide.frames, { duration: glide.ms, easing: GLIDE_EASE });
}

/** The follower glides from where it stood (`was`) to its place, now: null when it did not move. */
export function glideFrom(f: HTMLElement, was: Spot): Animation | null {
  const glide = glideOf(f, was);
  return glide ? playGlide(f, glide) : null;
}
