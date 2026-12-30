/**
 * A finished move's packs leave both hosts in the background: nobody waits for it, and what stays is the
 * sweep's (pack-cleanup.ts pruneTransfers). Counted as kept work, so a test waits for it by its promise.
 */
import { keepRunning, keptWork } from '../../lib/kept-work.js';

export function releaseMoveLater(move: { moveId: string; sourceHost: string; targetHost: string; waiting: readonly string[] }): void {
  void keepRunning(keptWork('movePacksRelease'), import('./pack-cleanup.js').then((m) => m.releaseMove(move)).catch(() => { /* the sweep's */ }));
}
