/**
 * Which copies on a host took tasks kept local while the machine was the user's own, for the settings page:
 * a machine marked as one other people use (shared-host.ts) gives them up at its next round, and one that is away
 * holds them until it is back. Kept in the host's profile, since a restart of this server takes nothing off a
 * machine. Each copy is its own part (a kind of host-replica.ts, a copy kind, the search docs): it is noted before
 * it is sent, and goes off the list when a whole round by the new rule was taken.
 */
import { log } from '../../logging/index.js';
import type { HostPrivacy } from '../replication/host-private.js';

const held = new Map<string, Promise<Set<string>>>();
const saves = new Map<string, ReturnType<typeof setTimeout>>();
/** A first fill notes every kind of a host within moments: one write for them. */
const SAVE_MS = 500;

function heldOf(host: string): Promise<Set<string>> {
  let parts = held.get(host);
  if (!parts) {
    parts = import('./host-profile.js').then(({ readHostProfile }) => readHostProfile(host)).then((p) => new Set(p.localHeld ?? []), () => new Set<string>());
    held.set(host, parts);
  }
  return parts;
}

async function save(host: string): Promise<void> {
  const parts = [...await heldOf(host)].sort();
  const { updateHostProfile } = await import('./host-profile.js');
  await updateHostProfile(host, (p) => { if (parts.length) p.localHeld = parts; else delete p.localHeld; })
    .catch((err) => log.session.warn('hosts: which copies hold local tasks could not be kept', { host, error: err instanceof Error ? err.message : String(err) }));
}

async function note(host: string, part: string, on: boolean): Promise<void> {
  const parts = await heldOf(host);
  if (parts.has(part) === on) return;
  if (on) parts.add(part); else parts.delete(part);
  if (saves.has(host)) return;
  const timer = setTimeout(() => { saves.delete(host); void save(host); }, SAVE_MS);
  timer.unref?.();
  saves.set(host, timer);
}

const aliasOf = (target: string): string => (target.startsWith('host:') ? target.slice('host:'.length) : target);

/**
 * A round of `part` to a host begins: asked before the round works out what the host leaves out, so a mark that
 * comes in between leaves the part on the list for the next round. Call the answer once the host took the round whole.
 */
export async function localCopyBegins(target: string, part: string, kept: () => Promise<Pick<HostPrivacy, 'tasks'>>): Promise<() => Promise<void>> {
  const host = aliasOf(target);
  const { hostIsShared } = await import('./shared-host.js');
  const goes = (await kept()).tasks.size > 0 && !(await hostIsShared(host));
  if (goes) await note(host, part, true);
  return async () => { if (!goes) await localCopyGone(host, part); };
}

/** The host holds nothing of `part` any more, under any of its names: a machine keeps one copy. */
export async function localCopyGone(target: string, part: string): Promise<void> {
  const host = aliasOf(target);
  const { daemonTwinsOfNow } = await import('./daemon-twins.js');
  for (const name of [host, ...daemonTwinsOfNow(host)]) await note(name, part, false);
}

/** The machines other people use that still hold copies of local tasks, by the names their rows have. */
export async function sharedStillHolding(): Promise<string[]> {
  const [{ sharedHostsNow }, { getConfig }] = await Promise.all([import('./shared-host.js'), import('../config-manager.js')]);
  const rows = (await getConfig({ view: true })).hosts ?? {};
  const out: string[] = [];
  for (const name of Object.keys(await sharedHostsNow() ?? {})) if (Object.hasOwn(rows, name) && (await heldOf(name)).size > 0) out.push(name);
  return out;
}

/** Tests: as a restart leaves it, once what was noted is on disk. */
export async function _localHeldRestartForTesting(): Promise<void> {
  for (const [host, timer] of [...saves]) { clearTimeout(timer); saves.delete(host); await save(host); }
  held.clear();
}
