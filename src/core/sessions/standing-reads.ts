/**
 * The one word on which tasks the standing pass reads and wakes (standing-asks.ts): a task may be kept
 * behind a question nobody read yet only while that pass will read it (decision-owner.ts
 * `follow`), so both ask here. 2026-12-24, a review: a task of a team he had stopped stayed behind such a
 * question for good, because the pass left that team alone and the status did not know.
 */
import { isOrgNode, orgEnabledCached } from '../org/org-enabled.js';
import { snoozedUntil } from '../snooze.js';
import { tasksByIdOf } from '../tasks-by-id.js';
import type { Task } from '../types.js';

/**
 * Whether the pass reads a task of `all`: not one of a plugin, of a team stopped or quieted in one step
 * (team-stop.ts), an Org node while the org is off (its note would be refused), nor a snoozed one, which
 * is not reminded before its date (snooze.ts).
 */
export function passReader(all: readonly Task[], nowMs = Date.now()): (task: Task) => boolean {
  const stopped = new Set(all.flatMap((t) => (t.team_stop?.members ?? []).map((m) => m.id)));
  const orgOff = !orgEnabledCached();
  const byId = tasksByIdOf(all);
  return (t) => !t.plugin_only && !stopped.has(t.id) && !(orgOff && isOrgNode(t)) && !snoozedUntil(t, byId, nowMs);
}
