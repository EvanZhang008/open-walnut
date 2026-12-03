/**
 * Stop the standby copy from the page (POST /api/leader-hosts/setup/stop, server core/leader/switch/standby-stop.ts):
 * the takeover off, a read back of the standby's watch, then the copies stop. A read back that cannot show it safe
 * stops nothing and says why (`refused`); the page reads its facts again either way.
 */
import { useState } from 'react';
import { stopStandbyCopy } from '@/api/leader-hosts';
import { ApiError } from '@/api/api-error';
import { log } from '@/utils/log';
import { useLeaderHosts } from './LeaderHostsContext';
import { readBackWords } from './standby-part-model';

export interface StandbyStop {
  busy: boolean;
  /** Why the last read back could not show it safe (nothing was stopped), or null. */
  refused: string | null;
  /** True once a stop went through. */
  stopped: boolean;
  stop(): Promise<boolean>;
}

/** Why nothing stopped, in the page's name of the host: a read back by its code, else the refusal's sentence. */
function reasonOf(err: unknown, name: string): string {
  const body = err instanceof ApiError && err.body && typeof err.body === 'object' ? err.body as { readBack?: unknown; step?: unknown; why?: unknown } : null;
  if (typeof body?.readBack === 'string') return readBackWords({ code: body.readBack, step: typeof body.step === 'string' ? body.step : undefined, why: typeof body.why === 'string' ? body.why : undefined }, name);
  return err instanceof Error ? err.message : String(err);
}

/** `name`: the page's name of the host that keeps the copy. */
export function useStandbyStop(name: string): StandbyStop {
  const ctx = useLeaderHosts();
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  const [stopped, setStopped] = useState(false);
  const stop = async (): Promise<boolean> => {
    if (busy) return false;
    setBusy(true);
    setRefused(null);
    try {
      await stopStandbyCopy();
      setStopped(true);
      return true;
    } catch (err) {
      log.debug('leader-standby', 'stop not done', { error: reasonOf(err, name) });
      setRefused(reasonOf(err, name));
      return false;
    } finally {
      await ctx?.refresh().catch(() => false);
      setBusy(false);
    }
  };
  return { busy, refused, stopped, stop };
}
