/**
 * Where the engine rail of the model picker shows its names (ProviderRail, globals.css "Engine rail").
 *
 * The rail widens to show each engine's name. Widened over the models it hid the start of every model's
 * name, so neither list could be read beside the other: it widens to the left, out of the picker, when the
 * window has that room. Read when the pointer or the focus comes in, as the picker may have moved since.
 */
/** Kept free between the widened rail and the window's edge. */
const WINDOW_MARGIN = 8;

export interface RailBox { left: number; top: number; bottom: number }

/** The widened rail's place out of the picker: how far its top is scrolled out of view, and the height of
 *  what shows. Null when there is no room on the left: it widens over the models. */
export function railNamesLeft(slot: RailBox, picker: RailBox, grows: number): { clipTop: number; height: number } | null {
  if (slot.left - grows < WINDOW_MARGIN) return null;
  const top = Math.max(slot.top, picker.top);
  const height = Math.min(slot.bottom, picker.bottom) - top;
  return height > 0 ? { clipTop: top - slot.top, height } : null;
}

/** Marks the slot before the rail widens. On the element, not in state: the widening is the sheet's
 *  (`:hover`), and a mark one frame later would show the rail over the models first. */
export function placeRailNames(slot: HTMLElement): void {
  const picker = slot.closest<HTMLElement>('.model-picker');
  if (!picker) return;
  const css = getComputedStyle(slot);
  const width = (name: string) => parseFloat(css.getPropertyValue(name)) || 0;
  const box = picker.getBoundingClientRect();
  const at = railNamesLeft(slot.getBoundingClientRect(),
    { left: box.left, top: box.top + picker.clientTop, bottom: box.top + picker.clientTop + picker.clientHeight },
    width('--model-picker-rail-wide') - width('--model-picker-rail-narrow'));
  if (!at) { delete slot.dataset.names; return; }
  slot.dataset.names = 'left';
  slot.style.setProperty('--rail-clip-top', `${at.clipTop}px`);
  slot.style.setProperty('--rail-shown-height', `${at.height}px`);
}
