/**
 * The standby copy's own part in its host's Details (StandbyCopyEntry.tsx), as the page says it: whether the copy can
 * take over by itself (main-walnut-model.ts takeoverRow), the one action that stops it, what stopping loses, and once
 * it was stopped, when.
 */
import type { LeaderHostsFacts } from '@/api/leader-hosts';
import { serverMachineOr } from '@/utils/host-display-label';
import { clockTime } from '@/utils/time';
import { ago } from './leader-hosts-model';

export const STOP_HELP = 'Turns the automatic takeover off, checks that none will start from the copy, then stops copying.';
export const STOPPING_LOSES_LABEL = 'If you stop it';
export const STOPPING_LOSES = 'No machine can take over and no switch is possible until a new first copy is whole. The copy here stays until you delete it.';

/** Why a stop did not go through (useStandbyStop.ts): its read back, another refusal, or no answer at all. */
export type StopRefusal =
  | { kind: 'read-back'; why: string; takeoverOff: boolean; code?: string; step?: string }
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

/** The standby's takeover check as the end of "when it last checked, X ..." (core/leader/switch/standby-stop.ts ACTIVE). */
const ACTIVE: Record<string, string> = {
  watching: 'was still ready to take over',
  gone: 'found your main Walnut gone and may take over',
  'waiting-for-person': 'was waiting for you to confirm a takeover',
  started: 'was taking over',
  'given-up': 'had given up a takeover and may try again',
};

/**
 * Why a read back could not show a stop safe, in the page's names (the server's `readBack` code, its `step`; the
 * server's own sentence names the host by its alias, kept for any other caller).
 */
export function readBackWords(r: { code?: string; step?: string; why?: string } | null, name: string): string {
  switch (r?.code) {
    case 'unknown-machine': return `${name} is not one of the machines the leader switch moves between, so Walnut cannot ask it`;
    case 'unreached': return `Walnut could not reach a witness to ask about ${name}`;
    case 'no-note': return `no witness has heard from ${name}'s takeover check yet (it may not run there)`;
    case 'stale': return `${name} last checked too long ago to tell what it does now`;
    case 'ahead': return `${name}'s last check is dated ahead of ${serverMachineOr('this computer')}'s clock`;
    case 'not-yet': return `${name} has not checked since it was turned off; it checks when the next copy arrives`;
    case 'active': return `when it last checked, ${name} ${ACTIVE[r.step ?? ''] ?? `was ${r.step}`}`;
    default: return r?.why ?? 'Walnut could not tell';
  }
}
