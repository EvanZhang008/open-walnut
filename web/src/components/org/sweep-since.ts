/** The moment the Threads sweep's switch came on (experiment threads_sweep; useThreadSweep.ts): what is unread from before it is the older cards. */
import { useEffect, useState } from 'react';
import { startThreadSweep } from '@/api/org-threads-sweep';
import { experimentOnAt } from '@/hooks/useExperimental';
import { log } from '@/utils/log';
import { SWEEP_ID } from '../../../../src/core/org/thread-sweep';

/** One call for the whole page: every list waits on the same answer. A call that brought no moment (it failed, or the server has the switch off) is made again by the next list that mounts. */
let starting: Promise<string | null> | null = null;
function startOnce(): Promise<string | null> {
  starting ??= startThreadSweep()
    .catch((err: unknown) => {
      log.warn('threads', 'the sweep could not read when its switch came on', { error: err instanceof Error ? err.message : String(err) });
      return null;
    })
    .then((since) => { if (!since) starting = null; return since; });
  return starting;
}

/**
 * The moment the switch came on: as the page's config says, else as the server recorded it on this
 * page's own call; undefined until known. `switchOn`: the switch itself. Off, the moment this page
 * was told is forgotten with the call that brought it: turned on again in the same page, the server
 * records a new moment, and the page asks for that one (the count of older cards and what
 * "Acknowledge all before" reads go by the same moment).
 */
export function useSweepSince(on: boolean, switchOn: boolean): string | undefined {
  const recorded = on ? experimentOnAt(SWEEP_ID) : undefined;
  const [started, setStarted] = useState<string | null>(null);
  useEffect(() => {
    if (switchOn) return;
    starting = null;
    setStarted(null);
  }, [switchOn]);
  useEffect(() => {
    if (!on || recorded || started) return undefined;
    let live = true;
    void startOnce().then((since) => { if (live && since) setStarted(since); });
    return () => { live = false; };
  }, [on, recorded, started]);
  return on ? recorded ?? started ?? undefined : undefined;
}
