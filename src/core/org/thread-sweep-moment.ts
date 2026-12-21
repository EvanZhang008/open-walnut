/**
 * The moment the sweep of the Threads view came on (experiment threads_sweep, thread-sweep.ts): an
 * ISO time in config.yaml beside the switch (`experimental_on.threads_sweep`), the store and the
 * pure rule of threads_holding_ack (holding-ack-switch.ts holdingAckMoment). Cards unread from
 * before it are the older ones, cleared in one act; so the moment follows the switch:
 *
 *   - a write of the switches that turns it on records now, whatever an earlier time it was on left
 *     recorded (a moment the same write set itself is kept: the operator's);
 *   - a write that turns it off takes the moment off, so turning it on again starts a new one and
 *     the cards that arrived while it was off are older, not recent;
 *   - `start` (the page, POST /api/v1/org/threads-sweep/start) is the fallback for a switch turned
 *     on outside those writes (config.yaml edited by hand): on with none recorded, it records now.
 *
 * The switches are written by ONE door, PUT /api/config (src/web/routes/config.ts: Settings, the
 * command line and an agent's write all go through it), which calls sweepSwitchWritten after its
 * write. A test run's own switches are its own copy and never reach config.yaml: they move no
 * moment. Only the leader records or removes it; a replica reads the leader's copy. One call at a
 * time in this process: two pages that call `start` together get the same moment.
 */
import { log } from '../../logging/index.js';
import { experimentalEnabled } from '../experimental.js';
import { isFollower } from '../server-role.js';
import type { Config } from '../types.js';
import { holdingAckMoment } from './holding-ack-switch.js';
import { SWEEP_ID } from './thread-sweep.js';

let moments: Promise<unknown> = Promise.resolve();

function oneAtATime<T>(fn: () => Promise<T>): Promise<T> {
  const next = moments.then(fn, fn);
  moments = next.catch(() => {});
  return next;
}

/**
 * The moment to keep, and what config.yaml should get, after a write of the switches: `was` and `on`,
 * the switch before and after it; `recorded`, the moment stored after it; `sent`, the moment the
 * write itself set (a string), if any. Turned on by this write with none sent: now, a recorded one
 * being from an earlier time it was on. Else holdingAckMoment: kept while on, recorded when on with
 * none, taken off when off. Pure.
 */
export function sweepMomentAfter(was: boolean, on: boolean, recorded: unknown, sent: unknown, now: string): { since: string | undefined; write?: string | null } {
  const earlier = on && !was && typeof sent !== 'string';
  return holdingAckMoment(on, earlier ? undefined : recorded, now);
}

/** Store the moment (null takes it off), beside the switch; `tell`: the pages hear it (they read it with the switch, useExperimental.ts experimentOnAt). */
async function keep(moment: string | null, tell: boolean): Promise<void> {
  const { updateConfig } = await import('../config-manager.js');
  // A null removes the key (config-section-write.ts: `experimental_on` merges, key by key).
  const experimental_on = { [SWEEP_ID]: moment } as unknown as Record<string, string>;
  await updateConfig({ experimental_on });
  if (!tell) return;
  const { emitConfigChanged } = await import('../config-broadcast.js');
  emitConfigChanged({ experimental_on }, ['web-ui'], { source: 'threads-sweep' });
}

/**
 * The moment threads_sweep came on, or null with the switch off. `record` (the page's `start`): with
 * the switch on and no moment recorded this call records now, and with it off a moment left recorded
 * is taken off (the leader only); else nothing is written and an unrecorded moment reads as null.
 */
export function sweepSince(record: boolean, by?: string): Promise<string | null> {
  return oneAtATime(async () => {
    const { getConfig, isFallbackConfig } = await import('../config-manager.js');
    const config = await getConfig();
    const on = experimentalEnabled(config.experimental, SWEEP_ID);
    const moment = holdingAckMoment(on, config.experimental_on?.[SWEEP_ID], new Date().toISOString());
    if (moment.write === undefined) return moment.since ?? null;
    // A fallback config (config.yaml unreadable) is no reading: nothing is recorded or removed for it.
    if (!record || isFollower() || isFallbackConfig(config)) return null;
    await keep(moment.write, true);
    log.task.info(moment.write ? 'threads sweep: the moment the switch came on is recorded' : 'threads sweep: the switch is off, its moment is taken off', { ...(moment.write ? { since: moment.write } : {}), by });
    return moment.write;
  });
}

/**
 * A write of the switches is down (PUT /api/config, after its write): the moment follows what it did
 * to threads_sweep (sweepMomentAfter). `was`: the switches as stored before the write; `sent`: the
 * `experimental_on` the same write carried, if any. The door's own change event carries the moment, so
 * none is sent here. Never throws: the switches are written already, and `start` records a moment
 * this could not.
 */
export function sweepSwitchWritten(was: Config['experimental'], sent: unknown, by?: string): Promise<void> {
  return oneAtATime(async () => {
    try {
      if (isFollower()) return;
      const { getConfig, isFallbackConfig } = await import('../config-manager.js');
      const config = await getConfig();
      if (isFallbackConfig(config)) return;
      const sentMoment = sent && typeof sent === 'object' ? (sent as Record<string, unknown>)[SWEEP_ID] : undefined;
      const wasOn = experimentalEnabled(was, SWEEP_ID);
      const on = experimentalEnabled(config.experimental, SWEEP_ID);
      const moment = sweepMomentAfter(wasOn, on, config.experimental_on?.[SWEEP_ID], sentMoment, new Date().toISOString());
      if (moment.write === undefined) return;
      await keep(moment.write, false);
      log.task.info(moment.write ? 'threads sweep: the switch came on, its moment is recorded' : 'threads sweep: the switch went off, its moment is taken off', { ...(moment.write ? { since: moment.write } : {}), by });
    } catch (err) {
      log.task.warn('threads sweep: the moment did not follow the switch', { error: err instanceof Error ? err.message : String(err) });
    }
  });
}
