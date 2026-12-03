/**
 * The standby copy's own part in its host's Details (StandbyCopyEntry.tsx), as the page says it: whether the copy can
 * take over by itself (main-walnut-model.ts takeoverRow), the one action that stops it, what stopping loses, and once
 * it was stopped, when.
 */
import type { LeaderHostsFacts } from '@/api/leader-hosts';
import { clockTime } from '@/utils/time';
import { ago } from './leader-hosts-model';

export const STOP_HELP = 'Turns the automatic takeover off, checks that none will start from the copy, then stops copying.';
export const STOPPING_LOSES_LABEL = 'If you stop it';
export const STOPPING_LOSES = 'No machine can take over and no switch is possible until a new first copy is whole. The copy here stays until you delete it.';

/** Why a stop did not go through (useStandbyStop.ts): its read back, another refusal, or no answer at all. */
export type StopRefusal =
  | { kind: 'read-back'; why: string; takeoverOff: boolean }
  | { kind: 'refused'; why: string }
  | { kind: 'unknown'; why: string };

/**
 * The red line of a stop that did not go through, `name` the host that keeps the copy: what did not happen first, then
 * the read back's detail, then what still runs. When this server turned the automatic takeover off for it, that is
 * said apart: the standby has not confirmed it, so nothing says none will start there. With no answer, that it is not
 * known.
 */
export function refusalLine(r: StopRefusal, name: string): string {
  if (r.kind === 'unknown') return `Can't tell whether the stop went through: ${r.why}. Stop the copy again to find out.`;
  if (r.kind === 'refused') return r.why;
  const off = r.takeoverOff ? ' Your main Walnut turned the automatic takeover off for it.' : '';
  return `Not stopped: ${name} has not confirmed it won't take over (${r.why}).${off} The copy still runs.`;
}

/**
 * The takeover row while a stop waits on the standby: this server turned the takeover off for it and the standby has
 * not confirmed (the hook's last refusal, or the server's last stop, which outlives a reload). Null otherwise.
 */
export function takeoverOffUnconfirmed(f: LeaderHostsFacts, alias: string, name: string, refused: StopRefusal | null): string | null {
  const s = f.standbyStop;
  const server = !!s && !s.stopped && s.host === alias && s.takeoverTurnedOff;
  const here = refused?.kind === 'read-back' && refused.takeoverOff;
  return server || here ? `Turned off here for the stop. Not confirmed by ${name} yet.` : null;
}

/** This main Walnut keeps its standby copy on host `alias`, and this window may act on it. */
export function holdsHere(f: LeaderHostsFacts | null | undefined, alias: string): boolean {
  return !!f?.on && !!f.canAct && !!f.here?.leads && f.standby?.host === alias;
}

/** "Stopped at 9:52 PM: ..." once a stop from this server went through for host `alias` and it holds no copy since. */
export function stoppedLine(f: LeaderHostsFacts | null | undefined, alias: string): string | null {
  const s = f?.on ? f.standbyStop : null;
  if (!s?.stopped || s.host !== alias || f?.standby?.host === alias) return null;
  return `Stopped at ${clockTime(s.at)}: no takeover will start from it. The copy stays here until you delete it. To keep a copy again, set standby in config.yaml.`;
}

/** "Kept here: 12 s behind, in /srv/standby." on the host that keeps the copy. */
export function keptLine(f: LeaderHostsFacts): string {
  const s = f.standby;
  const behind = s?.behindS != null ? `${ago(s.behindS)} behind` : s?.underWay ? 'the first copy is on its way' : 'no copy landed yet';
  return `Kept here: ${behind}${s?.dir ? `, in ${s.dir}` : ''}.`;
}

/** A watch's state as the end of "at its last check, X's watch ..." (core/leader/switch/standby-stop.ts ACTIVE). */
const ACTIVE: Record<string, string> = {
  watching: 'still watches to take over',
  gone: 'found the leader gone and may take over',
  'waiting-for-person': 'waits for you to confirm a takeover',
  started: 'was taking over',
  'given-up': 'had given up a takeover, and may try again',
};

/**
 * Why a read back could not show a stop safe, in the page's names (the server's `readBack` code, its `step`; the
 * server's own sentence names the host by its alias, kept for any other caller).
 */
export function readBackWords(r: { code?: string; step?: string; why?: string } | null, name: string): string {
  switch (r?.code) {
    case 'unknown-machine': return `${name} is not one of the leader switch's machines, so its watch cannot be read back`;
    case 'unreached': return `no witness answered the read back of ${name}'s watch`;
    case 'no-note': return `none of the witnesses that answered has a check from ${name}'s watch (it may not be running there)`;
    case 'stale': return `${name}'s last check is too old to show what its watch does now`;
    case 'ahead': return `${name}'s last check is dated ahead of this clock`;
    case 'not-yet': return `${name}'s watch has not checked since the takeover was turned off; it does once the next copy lands`;
    case 'active': return `at its last check, ${name}'s watch ${ACTIVE[r.step ?? ''] ?? `was ${r.step}`}`;
    default: return r?.why ?? 'the read back did not answer';
  }
}
