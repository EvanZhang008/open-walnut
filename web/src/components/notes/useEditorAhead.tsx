import { memo, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

/**
 * One editor mounted before the note it will hold: on an empty note, while the page is idle, in a node that
 * is in no document (so no selector, focus or find meets it). The next note opened empty takes it.
 *
 * Why (2026-12-30): a note just made takes keys from the frame of its press, so its editor has to be there in
 * that frame, and making one (extensions, schema, plugins, view) was the largest part of it.
 *
 * Every note still has an editor of its own: one is taken once, for one `docKey`, and goes with its note. A
 * note that opens with text, or before the page was idle, gets an editor made for it as ever.
 */
export interface EditorSlot { id: string; el: HTMLElement }

let made = 0;
const newSlot = (): EditorSlot => ({ id: `ahead-${++made}`, el: document.createElement('div') });

/** `editor` drawn in `slot`, on the page or not; the same mounted one as long as the slot is the same. */
export const inSlot = (slot: EditorSlot | null, editor: ReactNode) => slot && createPortal(editor, slot.el, slot.id);

/**
 * Where a slot's editor stands on the page. Put there once: moved again, even to the same place, the browser
 * takes the focus off it, and the keys after that go nowhere.
 */
export const EditorSlotPlace = memo(function EditorSlotPlace({ el }: { el: HTMLElement }) {
  const at = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { at.current?.append(el); }, [el]);
  return <div ref={at} />;
});

/** Safari (the Mac app's WKWebView) has no requestIdleCallback. */
const FALLBACK_DELAY_MS = 1_000;
/** No deadline: a page that is never idle is not made to do this. */
function whenIdle(run: () => void): () => void {
  const w = window as Window & { requestIdleCallback?: (cb: () => void) => number; cancelIdleCallback?: (id: number) => void };
  if (w.requestIdleCallback) {
    const id = w.requestIdleCallback(run);
    return () => w.cancelIdleCallback?.(id);
  }
  const t = setTimeout(run, FALLBACK_DELAY_MS);
  return () => clearTimeout(t);
}

/**
 * `taken`: the slot whose editor holds the open note, null when the note has one made for it. `spare`: the
 * slot to keep an empty editor in. Draw both with `inSlot`, so the editor stays the same one when it is taken.
 */
export function useEditorAhead(on: boolean, docKey: string, empty: boolean): { taken: EditorSlot | null; spare: EditorSlot | null } {
  const [next, setNext] = useState<EditorSlot | null>(null);
  const held = useRef<{ docKey: string; slot: EditorSlot | null; used: EditorSlot | null }>({ docKey, slot: null, used: null });
  if (held.current.docKey !== docKey) {
    const { used } = held.current;
    // Taken once: `next` stays the slot of the note before until the page was idle again.
    const slot = on && empty && next !== used ? next : null;
    held.current = { docKey, slot, used: slot ?? used };
  }
  const { slot: taken, used } = held.current;
  const spare = on && next !== used ? next : null;
  const wanted = on && !spare;
  useEffect(() => (wanted ? whenIdle(() => setNext(newSlot())) : undefined), [wanted, used]);
  return { taken, spare };
}
