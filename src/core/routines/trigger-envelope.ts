/**
 * The message a fire delivers. The builder lives in
 * src/providers/trigger-envelope-core.ts because a host daemon builds the same
 * envelope for a fire no server claimed, and the session must not be able to
 * tell who built it; this module keeps the server's import path.
 */

import type { CronJob } from '../cron/types.js';
import { buildScheduledMessage } from '../../providers/trigger-envelope-core.js';

export {
  ITEMS_JSON_CAP, boundedItemsJson, buildScheduledMessage, buildTriggerBody, buildTriggerMessage, framedItemsBlock, triggerNote, TRIGGER_OUTSIDE_SOURCE,
} from '../../providers/trigger-envelope-core.js';

/**
 * A plain scheduled run of the `session` executor (a routine with no check):
 * same envelope, so the session sees one shape whether the clock or a script
 * decided, and whether this server or the host's daemon kept the clock.
 */
export function buildScheduledSessionMessage(job: Pick<CronJob, 'name' | 'schedule'>, prompt: string, slotMs?: number, nowMs = Date.now()): string {
  return buildScheduledMessage(job.name, prompt, {
    ...(slotMs !== undefined ? { dueAtMs: slotMs, deliveredAtMs: nowMs } : {}),
    ...(job.schedule?.kind === 'cron' && job.schedule.tz ? { tz: job.schedule.tz } : {}),
  });
}
