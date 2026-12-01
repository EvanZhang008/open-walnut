/**
 * stt.prewarm_on_start loads the dictation models when the person is here: at boot if they used
 * Walnut within the away age, otherwise at their first sign of activity after it.
 *
 * 2026-12-01 on the Mac: every deploy restarts the server, and every boot loaded the Qwen speech
 * model (about 2.5 GB) for its 30-minute idle life. Overnight, with deploys every 20 to 45 minutes
 * and nobody dictating, the model stayed resident nearly all night while the Mac reported memory
 * pressure (253 times that day). The browser still warms the engine the moment a recording starts
 * (POST /api/stt/warmup); this only moves the boot's load to when someone is there to use it.
 */

import { bus, EventNames } from '../event-bus.js';
import { awayAfterMs } from '../org/away-after.js';
import { log } from '../../logging/index.js';

const SUBSCRIBER = 'stt-boot-prewarm';

export interface BootPrewarmDeps {
  /** The person's latest activity anywhere (epoch ms), null when never seen. */
  lastSeenAt: () => Promise<number | null>;
  /** Load the models (prewarmSttEngines with the config read then). */
  prewarm: () => Promise<void>;
  now?: () => number;
}

/** 'now' when the person is here, 'deferred' when it waits for their first activity. */
export async function prewarmAtBoot(deps: BootPrewarmDeps): Promise<'now' | 'deferred'> {
  const now = deps.now ?? Date.now;
  const seen = await deps.lastSeenAt().catch(() => null);
  if (seen !== null && now() - seen < awayAfterMs()) {
    await deps.prewarm();
    return 'now';
  }
  log.stt.info('STT prewarm deferred until the person is back', { lastSeenAt: seen === null ? null : new Date(seen).toISOString() });
  bus.subscribe(SUBSCRIBER, () => {
    bus.unsubscribe(SUBSCRIBER);
    void deps.prewarm().catch((err) => {
      log.stt.warn('STT prewarm failed', { error: err instanceof Error ? err.message : String(err) });
    });
  }, { global: true, interest: [EventNames.TIME_BANKED] });
  return 'deferred';
}

/** Test seam: drop a deferred prewarm. */
export function _cancelBootPrewarmForTesting(): void {
  bus.unsubscribe(SUBSCRIBER);
}
