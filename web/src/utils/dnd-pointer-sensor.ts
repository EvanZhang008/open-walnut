/**
 * The pointer sensor every drag in the app uses: dnd-kit's, with its click guard ended by the
 * next press.
 *
 * Once a pointer drag starts, dnd-kit stops every click on the page (a capture listener on the
 * document), so the click the release makes never runs a card's button. When the drag ends or is
 * cancelled it takes that listener off on a 50 ms timer (AbstractPointerSensor.detach), and any
 * click until then is lost, a new press's included: 2026-12-19, home-board-scroll.spec.ts (main
 * CI, failed again alone, then 1 of 15 runs on a dev host): Move on a card pressed 47 ms after
 * Escape ended a drag reached the window and never the board; the same click 70 ms or more after
 * it opened the list every time.
 *
 * Here the guard also ends at the next press: a new pointerdown means the release's own click has
 * come and gone, so the click that follows it is the person's. The release's click is still
 * stopped as before (no press comes between a release and its click), and the timer still ends
 * the guard when no press comes.
 *
 * And it lasts until the release: a drag cancelled with Escape ends while the button is still down,
 * and a hand lets go long after dnd-kit's 50 ms. The release's click then opened the card just
 * dragged, and on Home that closed the Board under it (2026-12-23, 3 of 24 runs of
 * board-kanban-layout.spec.ts C50, whose release came late on a busy host). So the 50 ms count from
 * the release, not from the Escape.
 *
 * Guard: tests/web/dnd-pointer-sensor.test.ts (also: no file in web/src uses dnd-kit's own pointer,
 * mouse or touch sensor, and every DndContext names its sensors), and
 * tests/e2e/browser/board-kanban-dnd.spec.ts for the card that stays closed.
 */
import { PointerSensor as DndPointerSensor, type PointerSensorProps } from '@dnd-kit/core';

/** The parts of dnd-kit's sensor this reaches (private in its types; the guard test pins them on the installed version). */
interface SensorInternals {
  detach: () => void;
  /** The pointer passed its threshold: a drag began, and clicks are stopped. */
  activated: boolean;
  document: Document;
  documentListeners: { removeAll: () => void };
}

/** How long dnd-kit keeps its document listeners after a drag (AbstractPointerSensor.detach). */
export const DND_CLICK_GUARD_MS = 50;

export class PointerSensor extends DndPointerSensor {
  constructor(props: PointerSensorProps) {
    super(props);
    const self = this as unknown as SensorInternals;
    const detach = self.detach;
    // Another dnd-kit that no longer has these: keep its own behaviour.
    if (typeof detach !== 'function' || !self.document || typeof self.documentListeners?.removeAll !== 'function') return;
    const doc = self.document;
    let held = true;
    const release = () => { held = false; };
    const RELEASES = ['pointerup', 'pointercancel'] as const;
    for (const type of RELEASES) doc.addEventListener(type, release, true);
    self.detach = () => {
      detach.call(this);
      for (const type of RELEASES) doc.removeEventListener(type, release, true);
      // Only a pointer's click (detail counts its presses): Enter on a button goes through meanwhile.
      const stop = (e: MouseEvent) => { if (e.detail !== 0) e.stopPropagation(); };
      const end = () => {
        doc.removeEventListener('pointerdown', press, true);
        for (const type of RELEASES) doc.removeEventListener(type, endSoon, true);
        doc.removeEventListener('click', stop, true);
      };
      const press = () => { end(); self.documentListeners.removeAll(); };
      // dnd-kit's own timer ends its guard; this one ends what is added here.
      const endSoon = () => { setTimeout(end, DND_CLICK_GUARD_MS); };
      doc.addEventListener('pointerdown', press, true);
      if (!held || !self.activated) { endSoon(); return; }
      doc.addEventListener('click', stop, true);
      for (const type of RELEASES) doc.addEventListener(type, endSoon, true);
    };
  }
}
