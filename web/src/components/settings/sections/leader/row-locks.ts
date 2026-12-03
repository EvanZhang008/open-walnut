/**
 * The keys of a host row the switchable leader holds, each with why, as the server refuses them
 * (routes/switch-host-guard.ts):
 *
 * - a running leader switch needs the host (`switchNeeds`: it goes there, or the host keeps one of its witnesses):
 *   Edit, Turn off, Remove and turning its Walnut off wait for the switch to end;
 * - the host holds the standby copy (`standby.host`): Turn off and turning its Walnut off wait until the copy is
 *   stopped (its Details, Stop...); Remove asks to read back first (StandbyRemoveConfirm.tsx).
 *
 * Nothing with the experiment off, on a server that is not the main Walnut, or for a host neither holds.
 */
import type { HostNeed, LeaderHostsFacts } from '@/api/leader-hosts';
import type { Names } from './leader-hosts-model';

export interface RowLocks {
  /** Why Edit waits (null: it does not). */
  edit: string | null;
  /** Why Turn off waits. */
  off: string;
  /** Why Remove waits (null: its confirm reads back first, the standby host's). */
  remove: string | null;
  /** Why "Walnut on this host" stays on. */
  walnutOff: string;
  /** Why its update and tunnel wait (a running switch only: a restart could cut its link), or null. */
  parts: string | null;
}

/** A witness as a person reads it: `w3` is "witness 3" (the server's setup names them w1, w2, ...). */
export function witnessWords(id: string): string {
  const n = /^w(\d+)$/.exec(id);
  return `witness ${n ? n[1] : id}`;
}

export function listWords(items: string[]): string {
  return items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;
}

export function needLocks(need: HostNeed, name: string, target: string | null): RowLocks {
  const kept = listWords(need.witnesses.map(witnessWords));
  const until = `wait for the switch${target ? ` to ${target}` : ''} to end`;
  const why = need.target
    ? kept ? `it is moving your main Walnut there, and ${name} keeps ${kept}` : 'it is moving your main Walnut there'
    : `${name} keeps ${kept}, which the switch needs`;
  // Drawn once under the run of keys it holds (ContextMenu): it names them, so Turn off does not read unexplained.
  const cut = `Turn off and Remove ${until}: ${why}.`;
  return {
    edit: `Its address and sign-in wait too: a change could cut the link to ${kept || name}.`,
    off: cut,
    remove: cut,
    walnutOff: `Turning it off ${until.replace(/^wait/, 'waits')}: ${why}.`,
    parts: `Updating it and its tunnel wait too: a restart could cut the link to ${kept || name}.`,
  };
}

const STANDBY_LOCKS: RowLocks = {
  edit: null,
  off: 'Holds your standby copy: stop the copy first, in its Details (Stop...).',
  remove: null,
  walnutOff: 'Turning it off waits until the standby copy is stopped (Stop... below): it would end the copy too.',
  parts: null,
};

/** The locks of host row `alias`, or null when neither a running switch nor the standby copy holds it. */
export function rowLocks(f: LeaderHostsFacts | null | undefined, alias: string, n: Names): RowLocks | null {
  if (!f?.on) return null;
  const need = f.switchNeeds?.[alias];
  if (need && (need.target || need.witnesses.length > 0)) return needLocks(need, n.host(alias), f.switch?.host ? n.host(f.switch.host) : null);
  return f.here?.leads && f.standby?.host === alias ? STANDBY_LOCKS : null;
}

/** The standby copy is kept on host `alias`, by this main Walnut's config: its Remove reads back first. */
export function holdsStandby(f: LeaderHostsFacts | null | undefined, alias: string): boolean {
  return !!f?.on && !!f.here?.leads && f.standby?.host === alias && !f.switchNeeds?.[alias];
}
