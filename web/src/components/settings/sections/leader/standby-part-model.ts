/**
 * The standby copy's own part in its host's Details (StandbyCopyEntry.tsx), as the page says it: whether the copy can
 * take over by itself (main-walnut-model.ts takeoverRow), the one action that stops it, what stopping loses, and once
 * it was stopped, when.
 */
import type { LeaderHostsFacts } from '@/api/leader-hosts';
import { clockTime } from '@/utils/time';
import { ago } from './leader-hosts-model';

export const STOP_HELP = 'Turns off any takeover, then waits for a read back: none will start, run or wait. Then copies stop.';
export const STOPPING_LOSES = 'No machine can take over and no switch is possible until a new first copy is whole. The copy here stays until you delete it.';

/** This main Walnut keeps its standby copy on host `alias`, and this window may act on it. */
export function holdsHere(f: LeaderHostsFacts | null | undefined, alias: string): boolean {
  return !!f?.on && !!f.canAct && !!f.here?.leads && f.standby?.host === alias;
}

/** "Stopped at 9:52 PM: ..." once a stop from this server went through for host `alias` and it holds no copy since. */
export function stoppedLine(f: LeaderHostsFacts | null | undefined, alias: string): string | null {
  const s = f?.on ? f.standbyStop : null;
  if (!s?.stopped || s.host !== alias || f?.standby?.host === alias) return null;
  return `Stopped at ${clockTime(s.at)}: no takeover will start from it. The copy stays here until you delete it.`;
}

/** The stop's question, and what it says when the last read back could not show it safe. */
export function stopConfirmNote(refused: string | null): string {
  return refused ? `Can't confirm it is safe to stop the standby copy: ${refused}. Nothing was stopped.` : STOPPING_LOSES;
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
    case 'no-note': return `no witness this server reaches holds a check of ${name}'s watch (none answered, or it left none)`;
    case 'stale': return `${name}'s last check is too old to show what its watch does now`;
    case 'ahead': return `${name}'s last check is dated ahead of this clock`;
    case 'not-yet': return `${name}'s watch has not checked since the takeover was turned off; it does once the next copy lands`;
    case 'active': return `at its last check, ${name}'s watch ${ACTIVE[r.step ?? ''] ?? `was ${r.step}`}`;
    default: return r?.why ?? 'the read back did not answer';
  }
}
