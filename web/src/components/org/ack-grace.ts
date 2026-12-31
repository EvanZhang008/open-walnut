/**
 * His Acknowledge of a decision waits ACK_GRACE_MS on this page before it goes (src/core/org/decision-ack.ts). It ends the
 * question wherever it stands and the task that asked hears it at once, so an Undo after it went would have to take back what a
 * running task had read already. Held here, his Undo is one press and nobody was told. The card is greyed from his press on,
 * and a place that greys nothing lets it go as at any answer, its Undo in a toast (ack-undo-toast.ts), so nothing moves there later. It
 * goes sooner when he puts the greyed cards away or leaves the page; a page that dies in between leaves the question waiting.
 */
import { useSyncExternalStore } from 'react';
import { inputPressedAt } from '@/utils/input-time';
import { DECISION_BOX } from './ack-stay';

export const ACK_GRACE_MS = 10_000;

/** Why an answer did not go: he took it back himself. No failure is said for it. */
export const UNDONE = 'undone';

interface Wait { go: () => void; undo: () => void }
const waits = new Map<string, Wait>();
const heard = new Set<() => void>();
const tell = (): void => { for (const f of [...heard]) f(); };

/**
 * Sends `send` once the grace of the decision is over; resolves UNDONE when he took it back first. `keys`: every name it goes by
 * here (its card, its letter or item), so an answer or an Undo at any place that draws it finds the one wait. A second press lets the one before go.
 */
export function afterGrace<T>(keys: string | readonly string[], send: () => Promise<T>, ms = ACK_GRACE_MS): Promise<T | typeof UNDONE> {
  const names = typeof keys === 'string' ? [keys] : keys;
  clickWasPress();
  for (const key of names) waits.get(key)?.go();
  return new Promise((resolve, reject) => {
    let over = false;
    const once = (then: () => void) => (): void => { if (over) return; over = true; clearTimeout(timer); for (const key of names) if (waits.get(key) === wait) waits.delete(key); then(); tell(); };
    const wait: Wait = { go: once(() => { send().then(resolve, reject); }), undo: once(() => resolve(UNDONE)) };
    const timer = setTimeout(wait.go, ms);
    for (const key of names) waits.set(key, wait);
    tell();
  });
}

/** His Undo, or an answer of his to the same decision, which takes the place of the press: whether one was waiting. */
export function undoAck(key: string): boolean {
  const w = waits.get(key);
  if (w) clickWasPress();
  w?.undo();
  return !!w;
}

/**
 * A fast double press on Acknowledge, or on its Undo, is one press. At the first, something else comes under the pointer: its
 * Undo, "Hide all", a Reply, the next question of a list, after an Undo the Acknowledge again. The next ones at that place go
 * nowhere, whatever stands there by then, until the hand paused. Timed as the hand made them (inputPressedAt), so a page slow
 * to draw the first takes no second for a new press. A press elsewhere in between ends it: what comes next is new, however soon.
 */
const DOUBLE_PRESS_MS = 500, SAME_PLACE_PX = 24;
/** `at`: of the hand; `ran`: when the page came to it. */
interface Click { at: number; ran: number; x: number; y: number }
let click: Click | undefined, pressed: Click | undefined;
/** The newest click is the press of an Acknowledge or of its Undo. */
function clickWasPress(): void { if (click && Date.now() - click.ran < DOUBLE_PRESS_MS) pressed = click; }
function onClick(e: MouseEvent): void {
  const now: Click = { at: inputPressedAt(e), ran: Date.now(), x: e.clientX, y: e.clientY };
  if (pressed && now.at - pressed.at < DOUBLE_PRESS_MS && Math.hypot(now.x - pressed.x, now.y - pressed.y) < SAME_PLACE_PX) { pressed = now; e.preventDefault(); e.stopImmediatePropagation(); return; }
  click = now;
  pressed = undefined;
}

/** All of them go now. */
export function sendAcksNow(): void { for (const w of new Set(waits.values())) w.go(); }

export const ackWaits = (key: string): boolean => waits.has(key);
/** Calls `f` at each press that begins to wait, goes, or is taken back. */
export const onAckWaits = (f: () => void): (() => void) => { heard.add(f); return () => { heard.delete(f); }; };
/** Whether his press `ack` on card `id`, none for the card whole, is an Acknowledge of its decision that waits still. */
export const decisionWaits = (id: string, ack: string | undefined): boolean => (ack === undefined || ack === DECISION_BOX) && waits.has(id);
/** Calls `then` once the press that waits under `key` went or was taken back. */
export function ackOver(key: string, then: () => void): void { const off = onAckWaits(() => { if (!waits.has(key)) { off(); then(); } }); }
export const useDecisionWaits = (id: string, ack: string | undefined): boolean => useSyncExternalStore(onAckWaits, () => decisionWaits(id, ack), () => false);
/** Whether his Acknowledge of `key` can still be taken back. */
export const useAckWaits = (key: string): boolean => useSyncExternalStore(onAckWaits, () => waits.has(key), () => false);

if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', sendAcksNow);
  window.addEventListener('click', onClick, true);
}
