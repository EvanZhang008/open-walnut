/**
 * What was once known of which names are one machine, for the marks of `shared_hosts` (shared-host.ts).
 *
 * daemon-twins.ts says which names are one machine NOW, and only while each has a row that connects where it
 * did. A mark names one of them: once that row was deleted or renamed, the name that stayed counted as the
 * user's own, and what is kept local went to a machine other people use. So each name's host profile keeps the
 * names it ever proved one machine with and, for a marked machine, the addresses its rows had. A profile stays
 * when its row goes, so this holds through a deleted row and a restart. It is read only for a marked machine
 * that has no row any more: a row says what its machine is now, and an address or a name it once had may be
 * another machine's since. The user's own unmark ends it (forgetKeptNames).
 */
import { log } from '../../logging/index.js';
import type { Config } from '../types.js';
import { foundMachineKey } from './found-hosts.js';

export interface KeptNames { names: readonly string[]; at: readonly string[] }
export const NO_NAMES: KeptNames = { names: [], at: [] };

type Row = NonNullable<Config['hosts']>[string] | undefined;

/** Where a row connects, as what it has in common with another row of the same machine. Another port is another machine. */
export function placesOf(row: Row): string[] {
  const at = typeof row?.hostname === 'string' ? row.hostname.trim() : '';
  return [...(at ? [foundMachineKey(at, row?.port)] : []), ...(row?.endpoint ? [`net:${row.endpoint}`] : [])];
}

let version = 0;
/** Moves when what is kept does: a reader's own memo is as old as this. */
export const keptNamesVersion = (): number => version;

const words = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);

export async function keptNamesOf(host: string): Promise<KeptNames> {
  const { readHostProfile } = await import('./host-profile.js');
  try {
    const kept = (await readHostProfile(host)).oneMachine;
    return kept ? { names: words(kept.names), at: words(kept.at) } : NO_NAMES;
  } catch { return NO_NAMES; } // no name a profile can have, or a profile that cannot be read
}

async function add(host: string, more: KeptNames): Promise<void> {
  const had = await keptNamesOf(host);
  const names = more.names.filter((n) => n !== host && n !== '__local__' && !had.names.includes(n));
  const at = more.at.filter((a) => !had.at.includes(a));
  if (host === '__local__' || (!names.length && !at.length)) return;
  const { updateHostProfile } = await import('./host-profile.js');
  try {
    await updateHostProfile(host, (p) => {
      p.oneMachine = { names: [...new Set([...words(p.oneMachine?.names), ...names])].sort(), at: [...new Set([...words(p.oneMachine?.at), ...at])].sort() };
    });
    version++;
  } catch (err) {
    log.session.warn('hosts: that two names are one machine could not be kept', { host, names, error: err instanceof Error ? err.message : String(err) });
  }
}

/** `names` are one machine: kept with each of them. */
export async function rememberOneMachine(names: readonly string[]): Promise<void> {
  if (names.length < 2) return;
  for (const name of names) await add(name, { names, at: [] });
}

/** The row of `host`, a marked machine, connects to `at`. */
export async function rememberPlaces(host: string, at: readonly string[]): Promise<void> {
  await add(host, { names: [], at });
}

/**
 * The user said the machine of the names `own`, at `places`, is theirs: what was kept of it goes, and it goes from
 * what was kept of the names it was kept with and of `beside`, which stay as they are otherwise.
 */
export async function forgetKeptNames(own: readonly string[], places: readonly string[], beside: readonly string[]): Promise<void> {
  const { updateHostProfile } = await import('./host-profile.js');
  const all = new Set([...own, ...beside]);
  for (const host of own) for (const name of (await keptNamesOf(host)).names) all.add(name);
  for (const host of all) {
    const had = await keptNamesOf(host);
    const names = own.includes(host) ? [] : had.names.filter((name) => !own.includes(name));
    const at = own.includes(host) ? [] : had.at.filter((place) => !places.includes(place));
    if (names.length === had.names.length && at.length === had.at.length) continue;
    await updateHostProfile(host, (p) => { if (names.length || at.length) p.oneMachine = { names, at }; else delete p.oneMachine; });
    version++;
  }
}
