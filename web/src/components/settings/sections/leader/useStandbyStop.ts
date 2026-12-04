/**
 * Stop the standby copy from the page (POST /api/leader-hosts/setup/stop, server core/leader/switch/standby-stop.ts):
 * the takeover off, a read back of the standby's watch, then the copies stop. One that did not go through says why
 * (`refused`, worded by standby-part-model.ts refusalLine); the page reads its facts again either way.
 */
import { useState } from 'react';
import { stopStandbyCopy, type TakeoverOffResult } from '@/api/leader-hosts';
import { ApiError } from '@/api/api-error';
import { log } from '@/utils/log';
import { useServerPlatform } from '@/hooks/useHostDisplayLabel';
import { useLeaderHosts } from './LeaderHostsContext';
import { readBackWords, type StopRefusal } from './standby-part-model';

export interface StandbyStop {
  busy: boolean;
  /** Why the last stop did not go through, or null. */
  refused: StopRefusal | null;
  /** True once a stop went through. */
  stopped: boolean;
  /** The takeover off here and not confirmed, as the refused stop said, while the page could not read its facts again. */
  offResult: TakeoverOffResult | null;
  stop(): Promise<boolean>;
}

/** Why the stop (or the takeover's turn-off, useTakeoverOff.ts) did not go through, in the page's name of the host. */
export function refusalOf(err: unknown, name: string): StopRefusal {
  // No answer (the network, a timeout): whether the server stopped anything is not known.
  if (!(err instanceof ApiError)) return { kind: 'unknown', why: err instanceof Error ? err.message : String(err) };
  const body = err.body && typeof err.body === 'object' ? err.body as { code?: unknown; readBack?: unknown; step?: unknown; why?: unknown; takeoverTurnedOff?: unknown } : null;
  // A gateway's or a crashed route's answer (a 5xx with no code of Walnut's): not known either, never its raw words.
  if (err.status >= 500 && typeof body?.code !== 'string') return { kind: 'unknown', why: err.message };
  if (typeof body?.readBack === 'string') {
    const step = typeof body.step === 'string' ? body.step : undefined;
    return {
      kind: 'read-back',
      why: readBackWords({ code: body.readBack, step, why: typeof body.why === 'string' ? body.why : undefined }, name),
      takeoverOff: body.takeoverTurnedOff === true,
      code: body.readBack,
      ...(step ? { step } : {}),
    };
  }
  return { kind: 'refused', why: err.message };
}

/** `name`: the page's name of the host that keeps the copy; `host`: its row (null: a folder on this machine). */
export function useStandbyStop(name: string, host: string | null): StandbyStop {
  const ctx = useLeaderHosts();
  // A refusal is worded when a press fails (the server machine's name included): subscribed like every reader of the words.
  useServerPlatform();
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState<StopRefusal | null>(null);
  const [stopped, setStopped] = useState(false);
  const [offResult, setOffResult] = useState<TakeoverOffResult | null>(null);
  const stop = async (): Promise<boolean> => {
    if (busy) return false;
    setBusy(true);
    setRefused(null);
    let off: TakeoverOffResult | null = null;
    try {
      await stopStandbyCopy(host);
      setStopped(true);
      return true;
    } catch (err) {
      const r = refusalOf(err, name);
      log.debug('leader-standby', 'stop not done', { kind: r.kind, why: r.why });
      setRefused(r);
      // When the server answered, by its clock: the page's facts are dated by it too (withTurnOff).
      const at = err instanceof ApiError && typeof (err.body as { at?: unknown } | null)?.at === 'number' ? (err.body as { at: number }).at : Date.now();
      if (r.kind === 'read-back' && r.takeoverOff) off = { confirmed: false, host, at, code: r.code ?? '', why: r.why, ...(r.step ? { step: r.step } : {}), turnedOff: true };
      return false;
    } finally {
      // The page's facts say it from now on; read again they could not, what the stop answered stands in.
      const read = await ctx?.refresh().catch(() => false);
      setOffResult((prev) => (read ? null : off ?? prev));
      setBusy(false);
    }
  };
  return { busy, refused, stopped, offResult, stop };
}
