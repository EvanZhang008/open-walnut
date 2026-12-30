/**
 * The sessions whose writes the server's disk guard refused (507) in the current full-disk episode:
 * the only waiters a disk recovery wakes (machine-wake.ts). In memory by design: a full disk cannot
 * take a write, and a restart ends the episode anyway (the recovery edge is this process's own,
 * disk-watermark.ts onWritesResumed), so nothing after a restart would read it.
 *
 * Only a refused write counts. A task whose report says it waits on a machine may wait on another
 * machine or another failure (a device reconnecting, say), so that report alone must not let
 * "the data disk has room again" wake it.
 */

/** Session id -> when its last write was refused. */
const refused = new Map<string, number>();
const MAX = 2_000;

/** A write of `sessionId` got the disk guard's 507 now. */
export function noteDiskRefused(sessionId: string | undefined, nowMs = Date.now()): void {
  if (!sessionId) return;
  refused.delete(sessionId);
  refused.set(sessionId, nowMs);
  if (refused.size > MAX) refused.delete(refused.keys().next().value as string);
}

/** A refusal older than this is from an episode long over (one whose end this process missed). */
const KEEP_MS = 24 * 3_600_000;

/** The sessions refused in this episode: within the last day, up to `nowMs`. */
export function diskRefusedSessions(nowMs = Date.now()): ReadonlySet<string> {
  return new Set([...refused].filter(([, at]) => at <= nowMs && nowMs - at <= KEEP_MS).map(([sid]) => sid));
}

/**
 * The episode is over: its refusals up to `uptoMs` go (all, when not given). A pass that failed
 * keeps them for the next; a refusal after `uptoMs` belongs to the next episode.
 */
export function endDiskRefusedEpisode(uptoMs = Infinity): void {
  for (const [sid, at] of refused) if (at <= uptoMs) refused.delete(sid);
}
