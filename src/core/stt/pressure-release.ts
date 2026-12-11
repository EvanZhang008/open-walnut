/**
 * Machine memory pressure takes the dictation models nobody is using (releaseIdleSttEngines).
 *
 * 2026-12-10 on the Mac: memory pressure read warn for 35 minutes (22:44 to 23:20Z) while the boot
 * prewarm's Qwen speech model (2.5 GB, held for a configured 30-minute idle life) sat unused, almost
 * all of it in the compressor. A model used a few minutes before the pressure began must go once it
 * has sat idle long enough, so while the machine sheds this looks again every minute, not only when
 * shedding starts. The next recording warms the model again (POST /api/stt/warmup).
 */
import { releaseIdleSttEngines, STT_PRESSURE_IDLE_MS } from './index.js';
import { log } from '../../logging/index.js';

/** How often an idle model is looked for while the machine sheds memory. */
export const STT_PRESSURE_RECHECK_MS = 60_000;

type Subscribe = (fn: (shedding: boolean) => void) => () => void;

/** Release idle models when shedding starts and every STT_PRESSURE_RECHECK_MS while it lasts. Returns a stop. */
export function startSttPressureRelease(subscribe: Subscribe, release: (idleMs: number) => number = releaseIdleSttEngines): () => void {
  let timer: ReturnType<typeof setInterval> | null = null;
  const look = () => {
    try {
      const released = release(STT_PRESSURE_IDLE_MS);
      if (released) log.stt.info('memory pressure: idle dictation model released', { released });
    } catch (err) {
      log.stt.warn('memory pressure: dictation release failed', { error: err instanceof Error ? err.message : String(err) });
    }
  };
  const stopTimer = () => { if (timer) { clearInterval(timer); timer = null; } };
  const off = subscribe((shedding) => {
    if (!shedding) { stopTimer(); return; }
    look();
    if (!timer) {
      timer = setInterval(look, STT_PRESSURE_RECHECK_MS);
      timer.unref?.();
    }
  });
  return () => { stopTimer(); off(); };
}
