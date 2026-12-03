/**
 * The keys of a host row a running leader switch holds (GET /api/leader-hosts `switchNeeds`, server
 * core/leader/switch/switch-host-needs.ts): while the switch needs the host (it goes there, or the host keeps one of its
 * witnesses), the server refuses an edit, turning it or its Walnut off and removing it, and the row's menu says why
 * beside each key. Nothing with the experiment off, or no switch under way.
 */
import type { HostNeed, LeaderHostsFacts } from '@/api/leader-hosts';
import type { Names } from './leader-hosts-model';

export interface RowLocks {
  /** Why Edit waits. */
  edit: string;
  /** Why Turn off, Remove and turning its Walnut off wait. */
  cut: string;
}

/** A witness as a person reads it: `w3` is "witness 3" (the server's setup names them w1, w2, ...). */
export function witnessWords(id: string): string {
  const n = /^w(\d+)$/.exec(id);
  return `witness ${n ? n[1] : id}`;
}

function list(items: string[]): string {
  return items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;
}

export function needLocks(need: HostNeed, name: string, target: string | null): RowLocks {
  const kept = list(need.witnesses.map(witnessWords));
  const until = `Waits for the switch${target ? ` to ${target}` : ''} to end`;
  const why = need.target
    ? kept ? `it is moving your main Walnut there, and ${name} keeps ${kept}` : 'it is moving your main Walnut there'
    : `${name} keeps ${kept}, which the switch needs`;
  return {
    edit: `Its address and sign-in wait too: a change could cut the link to ${kept || name}.`,
    cut: `${until}: ${why}.`,
  };
}

/** The locks of host row `alias`, or null when no running switch needs it. */
export function rowLocks(f: LeaderHostsFacts | null | undefined, alias: string, n: Names): RowLocks | null {
  const need = f?.on ? f.switchNeeds?.[alias] : undefined;
  if (!need || (!need.target && need.witnesses.length === 0)) return null;
  return needLocks(need, n.host(alias), f?.switch?.host ? n.host(f.switch.host) : null);
}
