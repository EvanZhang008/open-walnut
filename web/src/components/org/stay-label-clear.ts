/**
 * A greyed card's stay label never stands over the reply field the card keeps usable in its stay
 * (2026-12-18 review r2, finding 1). After his Acknowledge or Follow up the card's one reply place stays
 * usable (FollowUp stayLive, utils/stay-live.ts), drawn where it was; the label is drawn by its row's rules
 * (thread-ack-stay.css: at the row's start, centred on it) or at his press (stay-press-place.ts), and both
 * could put it over that field: at 390 px a boxed card's field shares its line with the hidden Acknowledge
 * and Snooze, 63 px wide with its mic and Send stacked, and "Followed up" with Clear all lay on them; the
 * composer's box, positioned and later in the row, then took the clicks meant for the label's Undo and
 * Clear all (thread-ack-stays.spec.ts, three reds). So once the label is placed, a label that crosses a
 * live field moves beside it: to its right, its left, below or above it, inside the card or box it greys,
 * over the hidden keys whose room the stay keeps. Placed by what is drawn, the style set and read back.
 */
import { viewOf, type Box } from '@/utils/clip-ancestors';
import { insideLayerRelease } from '@/utils/layer-release-mark';

/** What of the label must be seen: its own box with every key in it (a key's margin may reach past the box). */
export function extentOf(slot: HTMLElement): Box {
  const s = slot.getBoundingClientRect();
  const e = { top: s.top, bottom: s.bottom, left: s.left, right: s.right };
  for (const k of Array.from(slot.children)) {
    const r = k.getBoundingClientRect();
    if (!r.width && !r.height) continue;
    e.top = Math.min(e.top, r.top); e.bottom = Math.max(e.bottom, r.bottom); e.left = Math.min(e.left, r.left); e.right = Math.max(e.right, r.right);
  }
  return e;
}

/** A reply field the stay leaves usable: the composer's box inside a part marked live. */
export const LIVE_FIELD = '[data-stay-live] .chat-input-container';
/** The room kept between the label and the field it moves off. */
const GAP = 8;
/** Set on a label this moved, so its next placement starts from its row's own rules. */
const MOVED = 'data-stay-cleared';

const crosses = (a: Box, b: Box): boolean => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
const boxOf = (el: Element): Box => { const r = el.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right }; };

/** What of a field is drawn: its box and every key in it (in a narrow row its 44 px Send reaches past a 63 px box). */
const KEYS = 'button, textarea, [role="button"]';
function drawnOf(field: Element): Box {
  const e = boxOf(field);
  for (const k of Array.from(field.querySelectorAll(KEYS))) {
    const r = boxOf(k);
    if (r.right <= r.left || r.bottom <= r.top) continue;
    e.top = Math.min(e.top, r.top); e.bottom = Math.max(e.bottom, r.bottom); e.left = Math.min(e.left, r.left); e.right = Math.max(e.right, r.right);
  }
  return e;
}

const area = (b: Box): number => Math.max(0, b.right - b.left) * Math.max(0, b.bottom - b.top);

/**
 * The part of a field `f` he sees: inside `view` (what its list's scroll box and the window show) and
 * outside `cover` (a row painted over it), the largest piece left when the cover cuts it. Null when none
 * of it is seen. Pure.
 */
export function seenPart(f: Box, view: Box, cover: Box | null): Box | null {
  const v = { left: Math.max(f.left, view.left), top: Math.max(f.top, view.top), right: Math.min(f.right, view.right), bottom: Math.min(f.bottom, view.bottom) };
  if (!area(v)) return null;
  if (!cover || !crosses(v, cover)) return v;
  const pieces = [
    { ...v, bottom: Math.min(v.bottom, cover.top) }, { ...v, top: Math.max(v.top, cover.bottom) },
    { ...v, right: Math.min(v.right, cover.left) }, { ...v, left: Math.max(v.left, cover.right) },
  ].filter((b) => area(b) > 0).sort((a, b) => area(b) - area(a));
  return pieces[0] ?? null;
}

/**
 * The live fields drawn in `host` (none inside the label itself), each as much of it as he sees
 * (seenPart): a field scrolled out of its list, or under the row the label stands in when that row sticks
 * at the list's edge and paints over it, is no field there to stand clear of. Counted whole, it moved the
 * label of a card taller than its list below the field, out of the list's view (2026-12-19,
 * thread-card-ack-all.spec.ts: "Acknowledged" drawn 13 to 47 px under the list's bottom edge after his press).
 * A field in the label's own row scrolls with it, so it counts whole wherever the list stands: read by what he
 * sees, a card out of view had no field, the label went back over it and took no press when he scrolled there
 * (2026-12-23, thread-ack-stays.spec.ts: his Undo under the composer).
 */
function fieldsIn(host: Element, slot: HTMLElement): Box[] {
  const row = slot.offsetParent;
  const stuck = row && getComputedStyle(row).position === 'sticky' ? row : null;
  return Array.from(host.querySelectorAll(LIVE_FIELD)).filter((f) => !slot.contains(f))
    .map((f) => (row?.contains(f) ? drawnOf(f) : seenPart(drawnOf(f), viewOf(f), stuck ? boxOf(stuck) : null)))
    .filter((b): b is Box => !!b);
}

/**
 * Where the label of extent `e` stands clear of every field in `fields`, inside `room`, nearest the
 * fields it crosses (`f`, their union): its right, its left, below, above. Null when none of those fits. Pure.
 */
export function clearPlace(e: Box, fields: readonly Box[], room: Box): { top: number; left: number } | null {
  const crossing = fields.filter((b) => crosses(e, b));
  if (!crossing.length) return { top: e.top, left: e.left };
  const f = crossing.reduce((u, b) => ({ top: Math.min(u.top, b.top), bottom: Math.max(u.bottom, b.bottom), left: Math.min(u.left, b.left), right: Math.max(u.right, b.right) }));
  const w = e.right - e.left;
  const h = e.bottom - e.top;
  const across = (left: number) => Math.max(room.left, Math.min(left, room.right - w));
  const down = (top: number) => Math.max(room.top, Math.min(top, room.bottom - h));
  const tries = [
    { top: down(e.top), left: f.right + GAP },
    { top: down(e.top), left: f.left - GAP - w },
    { top: f.bottom + GAP, left: across(e.left) },
    { top: f.top - GAP - h, left: across(e.left) },
  ];
  for (const t of tries) {
    const at: Box = { top: t.top, bottom: t.top + h, left: t.left, right: t.left + w };
    // One wider than the card's room stands at its left edge: over the field it would take no press at all.
    const inside = at.top >= room.top - 0.5 && at.bottom <= room.bottom + 0.5 && at.left >= room.left - 0.5 && at.right <= Math.max(room.right, room.left + w) + 0.5;
    if (inside && !fields.some((b) => crosses(at, b))) return t;
  }
  return null;
}

/** The host's box inside its border and padding: the room a label may stand in. */
function roomOf(host: HTMLElement): Box {
  const h = host.getBoundingClientRect();
  const cs = getComputedStyle(host);
  const px = (v: string) => parseFloat(v) || 0;
  return {
    top: h.top + px(cs.borderTopWidth) + px(cs.paddingTop), bottom: h.bottom - px(cs.borderBottomWidth) - px(cs.paddingBottom),
    left: h.left + px(cs.borderLeftWidth) + px(cs.paddingLeft), right: h.right - px(cs.borderRightWidth) - px(cs.paddingRight),
  };
}

/**
 * Moves the label `slot` (absolutely placed) off any live field of `host` it crosses (clearPlace), else
 * leaves it where its rules put it. `own`: the label is in its row's place (not at his press), so what this
 * set before is taken off first and its row's rules place it again. Returns whether it stands clear.
 */
export function clearOfFields(slot: HTMLElement, host: HTMLElement, own: boolean): boolean {
  // In a chat row out of the layout (WebKit's layer release, release-offscreen-layers.ts): no box to
  // measure, and taking the place off would draw the label over the field the frame the row is back.
  // The place it has stands; the sizes the row reports when it is back place it again.
  if (insideLayerRelease(slot)) return true;
  if (own && slot.hasAttribute(MOVED)) {
    slot.removeAttribute(MOVED);
    for (const k of ['top', 'left', 'right', 'bottom', 'transform'] as const) slot.style[k] = '';
  }
  // Not drawn (or a DOM with no layout): nothing to stand clear of.
  if (typeof slot.getClientRects !== 'function' || !slot.getClientRects().length) return true;
  const fields = fieldsIn(host, slot);
  if (!fields.length) return true;
  for (let pass = 0; pass < 3; pass++) {
    const e = extentOf(slot);
    const to = clearPlace(e, fields, roomOf(host));
    if (!to) return false;
    const dy = to.top - e.top;
    const dx = to.left - e.left;
    if (Math.abs(dy) < 0.01 && Math.abs(dx) < 0.01) return true;
    // From its drawn place, in its containing block's terms: its row's rules (a centring transform, a right edge) give way to a plain place.
    const cb = (slot.offsetParent as HTMLElement | null) ?? host;
    const c = cb.getBoundingClientRect();
    const s = slot.getBoundingClientRect();
    slot.setAttribute(MOVED, '');
    slot.style.transform = 'none';
    slot.style.right = 'auto';
    slot.style.bottom = 'auto';
    slot.style.top = `${s.top + dy - c.top - (cb.clientTop || 0)}px`;
    slot.style.left = `${s.left + dx - c.left - (cb.clientLeft || 0)}px`;
  }
  return !fieldsIn(host, slot).some((b) => crosses(extentOf(slot), b));
}
