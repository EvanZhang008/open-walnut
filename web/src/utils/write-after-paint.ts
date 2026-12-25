/**
 * The one place a write of his waits for the frame that shows his press, so what he did is drawn before
 * the write and what it draws. What waits here is sent at once when the page goes (`pagehide`) or is
 * hidden: no frame comes then, and a write left waiting was lost (2026-12-25 review: Acknowledge, then
 * leave the page in the frame after it: 0 of 4 presses were kept, 4 of 4 before the write waited). The
 * client sends a write made at that moment with keepalive (api/client.ts writeMayOutlivePage).
 *
 * A write never waits for a frame anywhere else (tests/web/write-after-paint-guard.test.ts): only what
 * draws may use after-paint.ts itself.
 */
import { readsSuspended } from '@/api/read-lifecycle';
import { afterPaintOrSoon } from './after-paint';

/** What waits for its frame, in the order of his presses. */
const waiting = new Set<() => void>();
/** All of it, now: what one of them leaves waiting meanwhile too (a Set's walk reaches what is added to it). */
const sendWaiting = (): void => { for (const send of waiting) send(); };

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function' && typeof document !== 'undefined') {
  window.addEventListener('pagehide', sendWaiting);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') sendWaiting(); });
}

/** A frame is drawn after his press: none in a hidden tab or a page on its way out. */
const frameComes = (): boolean => typeof requestAnimationFrame === 'function' && globalThis.document?.visibilityState !== 'hidden' && !readsSuspended();

/**
 * `send` once the frame being drawn is painted (250 ms at most, afterPaintOrSoon), sooner when the page
 * goes meanwhile, and in this very call when no frame comes. Once, and in the order asked for.
 */
export function writeAfterPaint(send: () => void): void {
  if (!waiting.size && !frameComes()) { send(); return; }
  const once = (): void => { if (waiting.delete(once)) send(); };
  waiting.add(once);
  afterPaintOrSoon(once);
}

/** The same wait inside an async function: the write is what follows the `await`. */
export const paintedBeforeWrite = (): Promise<void> => new Promise(writeAfterPaint);
