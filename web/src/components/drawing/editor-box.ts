/**
 * The editor measures where its box is on the page only when it mounts, the window resizes or the
 * page scrolls. A box that moved since (the Draw dialog sliding in, a pane opening beside a
 * session) put every click and a new text box off by that much: a text typed in the dialog sat
 * 350 px above where it was clicked, out of sight (2026-11-29). So it is measured again as the
 * pointer comes over it, before the click lands.
 */
interface BoxEditor {
  getAppState(): { offsetLeft: number; offsetTop: number };
  refresh(): void;
}

export function watchEditorBox(host: HTMLElement, editorOf: () => BoxEditor | null): () => void {
  let checked = 0;
  const check = () => {
    const now = performance.now();
    if (now - checked < 150) return;
    checked = now;
    const editor = editorOf();
    const box = host.querySelector('.excalidraw-container');
    if (!editor || !box) return;
    const { left, top } = box.getBoundingClientRect();
    const s = editor.getAppState();
    if (Math.abs(left - s.offsetLeft) > 0.5 || Math.abs(top - s.offsetTop) > 0.5) editor.refresh();
  };
  host.addEventListener('pointerover', check, true);
  host.addEventListener('pointermove', check, true);
  return () => {
    host.removeEventListener('pointerover', check, true);
    host.removeEventListener('pointermove', check, true);
  };
}
