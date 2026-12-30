/**
 * The repositories a task left on a host it now returns to, found through every move since.
 *
 * Each move records, on the session it started, what it left on the old host and where each repository
 * went (`engineSwitch.leftCopies`, `to`). Read back from the session the task runs in now, that names
 * the copy on `host` for each folder the task has today: after A to B to C, a move to A finds A's own
 * copies, also when a folder got another name on the way. Before, only a direct return did, and any
 * other made `name-2` beside the copy.
 */
import type { SessionRecord } from '../types.js';
import { normalizeHost } from './planner.js';
import type { LeftCopy } from './carry-types.js';

const trim = (p: string): string => p.replace(/\/+$/, '');

export function leftCopiesOn(host: string, current: SessionRecord, rows: readonly SessionRecord[]): LeftCopy[] {
  const out = new Map<string, LeftCopy>();
  /** A folder on the host a session ran on -> that folder on the host the task runs on now. */
  let nowOf: Map<string, string> | null = null;
  const seen = new Set<string>();
  for (let row: SessionRecord | undefined = current; row && !seen.has(row.claudeSessionId);) {
    seen.add(row.claudeSessionId);
    const sw: SessionRecord['engineSwitch'] = row.engineSwitch;
    if (!sw) break;
    // A switch of engine in the same place moved no folder.
    if (sw.fromHost !== undefined) {
      const before = new Map<string, string>();
      for (const l of sw.leftCopies ?? []) {
        const now: string | undefined = l.to ? (nowOf ? nowOf.get(trim(l.to)) : trim(l.to)) : undefined;
        if (now) before.set(trim(l.path), now);
        // The newest leaving is what the copy holds. One recorded before `to` was is found by its name.
        if (normalizeHost(sw.fromHost) === host && !out.has(trim(l.path)) && (now || !nowOf)) out.set(trim(l.path), { ...l, ...(now ? { now } : {}) });
      }
      nowOf = before;
    }
    row = rows.find((r) => r.claudeSessionId === sw.fromSessionId);
  }
  return [...out.values()];
}
