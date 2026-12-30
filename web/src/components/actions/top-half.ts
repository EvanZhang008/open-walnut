/**
 * How much of what he sees of a chat a card over it may take: half (more would push what he reads out of the window). One rule for the card that stands above the chat (SessionActionStrip useTopRoom)
 * and the one that floats over it from the top's one row (org/TopThreadRow.tsx).
 */
export const HALF = 0.5;

/**
 * The part of the panel's body a person sees, from where the top starts to where the composer
 * starts. The body is taller than that at both ends: the panel's header lies over its first rows
 * (globals.css, the header overlay), and with the glass edges on it runs on under the composer.
 * The start is the lower of the top's own edge and the header's: the top's margin follows the
 * header's measured height a frame late (useHeightVar), the header's box never. Where the header
 * does not reach the body (the Files split, a banner between them, a phone layer) nothing covers
 * it: he sees the whole of it, the top's own small margin included.
 */
function seenRoom(top: HTMLElement, body: HTMLElement, header: Element | null, aboveComposer: number): number {
  const from = body.getBoundingClientRect().top;
  const cover = header?.getBoundingClientRect().bottom ?? from;
  if (cover <= from + 1) return aboveComposer;
  return Math.max(0, aboveComposer - (Math.max(top.getBoundingClientRect().top, cover) - from));
}

/** The header of the panel that `body` is in. */
export const headerOf = (body: HTMLElement): Element | null => body.closest('.session-panel')?.querySelector(':scope > .session-panel-header') ?? null;

/**
 * The room the top `top` of a chat has: `above`, the body down to its composer, and `half`, the most a card takes of what he sees.
 * The body runs on under the composer's glass (a negative bottom margin, session-scroll-glass.css): only the part above it counts.
 */
export function topRooms(top: HTMLElement): { above: number; half: number } {
  const body = top.parentElement!;
  const above = body.clientHeight + Math.min(0, parseFloat(getComputedStyle(body).marginBottom) || 0);
  return { above, half: Math.floor(seenRoom(top, body, headerOf(body), above) * HALF) };
}
