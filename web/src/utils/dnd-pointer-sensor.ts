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
 * the guard when no press comes. Guard: tests/web/dnd-pointer-sensor.test.ts (also: no file in
 * web/src uses dnd-kit's own pointer, mouse or touch sensor, and every DndContext names its sensors).
 */
import { PointerSensor as DndPointerSensor, type PointerSensorProps } from '@dnd-kit/core';

/** The parts of dnd-kit's sensor this reaches (private in its types; the guard test pins them on the installed version). */
interface SensorInternals {
  detach: () => void;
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
    self.detach = () => {
      detach.call(this);
      const doc = self.document;
      const press = () => {
        doc.removeEventListener('pointerdown', press, true);
        self.documentListeners.removeAll();
      };
      doc.addEventListener('pointerdown', press, true);
      // dnd-kit's timer has ended the guard by then: nothing is left for a press to end.
      setTimeout(() => doc.removeEventListener('pointerdown', press, true), DND_CLICK_GUARD_MS);
    };
  }
}
