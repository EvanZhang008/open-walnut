/**
 * What a chat's live blocks become when its stream is subscribed again (useSessionStream): the
 * cached blocks (or an adopted snapshot's), or the blocks on screen when they hold the same ones.
 *
 * Every reconnect of the socket runs the subscribe again for each open chat. The cache keeps its own
 * copies of the blocks (session-cache.ts), so restoring it unconditionally gives a new array, and the
 * chat's panel and its whole history draw again, several times per dropped socket, for a reconnect
 * that brings nothing new. tests/web/stream-restore-keeps.test.ts.
 *
 * `sameBoundary`: the turn boundary (completedLen) did not move with them. A kept array draws
 * nothing, and the boundary is read at render time, so a moved one takes a new array.
 *
 * Taken blocks keep the birth of the block the chat held (stream-reducer.ts carryBornAt): a server
 * snapshot's copies have none.
 */
import { carryBornAt, type StreamingBlock } from '@/stream/stream-reducer';
import { sameJson } from '@/utils/same-json';

export function restoredBlocks(prev: StreamingBlock[], cached: readonly StreamingBlock[], sameBoundary = true): StreamingBlock[] {
  if (sameBoundary && prev.length === cached.length && prev.every((b, i) => b === cached[i] || sameJson(b, cached[i]))) return prev;
  return carryBornAt(prev, cached);
}
