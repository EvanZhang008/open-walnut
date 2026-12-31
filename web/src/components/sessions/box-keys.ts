/**
 * The keys that take a whole box to its start or end (Home, End, Cmd+arrow) reach the page, not the
 * box: the one box the reader last pressed in or wheeled takes them. Not while the focus is elsewhere:
 * words being typed, an open dialog and any control outside the box keep their keys.
 */
export function onBoxKeys(el: HTMLElement, onKey: (e: KeyboardEvent) => void): () => void {
  let touched = false;
  const touch = () => { touched = true; };
  const away = (e: Event) => { if (!el.contains(e.target as Node)) touched = false; };
  const doc = el.ownerDocument;
  const keydown = (e: KeyboardEvent) => {
    if (!touched || e.defaultPrevented) return;
    const t = e.target as HTMLElement | null;
    if (t && t !== doc.body && t !== doc.documentElement && !el.contains(t)) return;
    if (t && (t.isContentEditable || t.closest('input, textarea, select, [contenteditable]'))) return;
    onKey(e);
  };
  el.addEventListener('pointerdown', touch, { passive: true });
  el.addEventListener('wheel', touch, { passive: true });
  doc.addEventListener('pointerdown', away, { passive: true, capture: true });
  doc.addEventListener('wheel', away, { passive: true, capture: true });
  doc.addEventListener('keydown', keydown);
  return () => {
    el.removeEventListener('pointerdown', touch);
    el.removeEventListener('wheel', touch);
    doc.removeEventListener('pointerdown', away, { capture: true });
    doc.removeEventListener('wheel', away, { capture: true });
    doc.removeEventListener('keydown', keydown);
  };
}

/** Home, or Cmd+Up: with Shift they extend a selection. */
export const isToStartKey = (e: KeyboardEvent): boolean => !e.shiftKey && (e.key === 'Home' || (e.metaKey && e.key === 'ArrowUp'));
/** End, or Cmd/Ctrl+Down. */
export const isToEndKey = (e: KeyboardEvent): boolean => e.key === 'End' || ((e.metaKey || e.ctrlKey) && e.key === 'ArrowDown');
