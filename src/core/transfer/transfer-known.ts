/**
 * What is already known against a transfer, for the window a person picks it in (GET
 * /tasks/:id/transfer-options): which machines are not connected now, and which engines a machine
 * has said it does not have. Everything here is read from what Walnut keeps (the host's connection
 * state, its last answer about its engines): opening the window never waits for a slow machine, and
 * what is not known stays pickable. The transfer itself asks again (move-check.ts, switchHostBlocker).
 */
import { thisMachine } from '../own-machine.js';
import { isFollower } from '../server-role.js';
import type { HostDef, HostStatus } from '../hosts/host-status.js';
import type { SessionEngine } from '../types.js';
import { LOCAL_HOST } from './planner.js';

/**
 * Whether a machine is not reachable now, from its status alone. A link that is up, a machine never
 * dialed yet, one whose first connect runs and one that only just dropped are not "away": a transfer
 * connects to them on its own, and waits a moment for a link that comes back (the same after this
 * machine's own sleep). Away is what Walnut
 * tried and did not reach, and a machine only the door reaches, where no task can be set up.
 */
export function hostAwayNow(s: Pick<HostStatus, 'connected' | 'phase' | 'lastError' | 'lastWoke' | 'firstConnect' | 'via'>): boolean {
  if (s.connected) return false;
  return s.phase === 'off' || s.phase === 'failed' || s.via === 'door' || (!!s.lastError && !s.lastWoke && !s.firstConnect);
}

export interface KnownAgainst {
  /** The machines that are not connected now, by alias. */
  away: ReadonlySet<string>;
  /** Why this pair cannot run, as a sentence with no full stop, or null. */
  why: (engine: SessionEngine, host: string) => string | null;
  /** A connected machine is being asked about its engines behind this answer: read it again in a moment. */
  asking: boolean;
  /** Those machines, by alias. */
  askingOf: ReadonlySet<string>;
}

/** `hosts`: each other machine of the window, by alias, with the name it is shown under. */
export async function knownAgainstTransfer(engines: readonly SessionEngine[], hosts: ReadonlyArray<{ alias: string; name: string }>): Promise<KnownAgainst> {
  const [{ hostStatusFrame }, { knownHostEngines, saysNotInstalled }, { engineOffNow }, { engineMissingWords, engineOffSentence }, { getConfig }] = await Promise.all([
    import('../hosts/host-connect-action.js'), import('../agents/host-engines.js'), import('../agents/engine-switch-gate.js'),
    import('../sessions/engine-start-words.js'), import('../config-manager.js'),
  ]);
  const rows = (await getConfig()).hosts ?? {};
  const names = new Map([[LOCAL_HOST, thisMachine() as string], ...hosts.map((h) => [h.alias, h.name] as const)]);
  // A follower dials no machine: it has no word of its own on which are away.
  const away = new Set(isFollower() ? [] : hosts.filter((h) => {
    const def = Object.hasOwn(rows, h.alias) ? rows[h.alias] as HostDef : undefined;
    return !!def && hostAwayNow(hostStatusFrame(h.alias, def));
  }).map((h) => h.alias));
  const known = new Map<string, Awaited<ReturnType<typeof knownHostEngines>> | null>(await Promise.all([...names.keys()].map(async (alias) =>
    [alias, await knownHostEngines(alias).catch(() => null)] as const)));
  const off = new Set((await Promise.all(engines.map(async (id) => (await engineOffNow(id) ? id : null)))).filter(Boolean));
  return {
    away,
    asking: [...known.values()].some((k) => k?.asking),
    askingOf: new Set([...known].filter(([, k]) => k?.asking).map(([alias]) => alias)),
    why: (engine, host) => {
      if (off.has(engine)) return engineOffSentence(engine);
      const name = names.get(host) ?? host;
      if (away.has(host)) return `${name} is not connected now`;
      const row = known.get(host)?.engines[engine];
      return row && saysNotInstalled(row) ? engineMissingWords(engine, name, row) : null;
    },
  };
}
