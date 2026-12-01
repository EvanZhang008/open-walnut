/**
 * How wide a session history's own content is, for "it never scrolls sideways" checks.
 *
 * On Mac desktop WebKit the history carries `data-keep-tiled`, and globals.css gives it a hidden
 * 2049 px wide line so its content layer stays tiled (web/src/utils/webkit-layer-tiling.ts): its
 * scrollWidth is then about 2100 whatever the content. That line is not content and nobody can
 * scroll to it (overflow-x hidden, which this measure returns for the check to assert, and the
 * history puts back any sideways scroll). So the width is read with the mark taken off for that
 * one synchronous read: what the messages themselves need, the measure every check meant.
 *
 * Pass it to `locator.evaluate(sessionHistoryWidth)`: it must stay self-contained.
 */
export function sessionHistoryWidth(el: Element): {
  scrollWidth: number;
  clientWidth: number;
  overflowX: string;
  keepTiled: boolean;
} {
  const box = el as HTMLElement;
  const keepTiled = box.hasAttribute('data-keep-tiled');
  if (keepTiled) box.removeAttribute('data-keep-tiled');
  const scrollWidth = box.scrollWidth;
  if (keepTiled) box.setAttribute('data-keep-tiled', '');
  return { scrollWidth, clientWidth: box.clientWidth, overflowX: getComputedStyle(box).overflowX, keepTiled };
}
