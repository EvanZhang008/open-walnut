/**
 * Whether other people use a machine too (config `shared_hosts`, Settings > Remote Hosts > This host).
 *
 * A task kept local (`Task.sync_hold`) stays out of outside services. The user's own machines hold it
 * like any task; a machine somebody else works on too is where its text could be read by them, so a
 * session moves it there only on the user's words (transfer/private-consent.ts, `sharedHow`).
 *
 * One machine has several names (an SSH alias, its host network name): marked under one, it is shared
 * under all of them. `hostIsShared` is for what is copied to a host without anyone asking: a pod and a
 * host no row names count there too, since a copy cannot be taken back. A move asks only for `marked`.
 */
import type { Config } from '../types.js';
import { isPodRow } from '../pods/rows.js';
import { isTestPod } from '../../pods/protocol.js';
import { normalizeHostKey } from '../host-key.js';
import { CLOUD_BOX_HOST_ALIAS } from './cloud-box-host.js';

export type SharedHow = 'marked' | 'pod' | 'unknown';

type SharedConfig = Pick<Config, 'shared_hosts' | 'hosts'>;

/** Why `host` counts as shared, or null for a machine of the user's own. `same`: whether two names are one machine. Pure. */
export function sharedIn(config: SharedConfig, host: string | null | undefined, same: (a: string, b: string) => boolean = (a, b) => a === b): SharedHow | null {
  const key = normalizeHostKey(host);
  if (key === '__local__') return null;
  const hosts = config.hosts ?? {};
  const row = Object.hasOwn(hosts, key) ? hosts[key] : undefined;
  const at = row?.hostname;
  for (const [name, on] of Object.entries(config.shared_hosts ?? {})) {
    if (on !== true) continue;
    if (name === key || same(name, key) || (!!at && Object.hasOwn(hosts, name) && hosts[name]?.hostname === at)) return 'marked';
  }
  if (isPodRow(row) || isTestPod(key)) return 'pod';
  return row || key === CLOUD_BOX_HOST_ALIAS ? null : 'unknown';
}

/** The same, by the settings and the links as they are now. */
export async function sharedHow(host: string | null | undefined): Promise<SharedHow | null> {
  const [{ getConfig }, { joinedTwins }, { sameMachine }] = await Promise.all([
    import('../config-manager.js'), import('./joined-twins.js'), import('../session-channel/revoked-hosts.js'),
  ]);
  const config = await getConfig();
  const main = new Map(joinedTwins(config.hosts ?? {}, config.net).map((t) => [t.alias, t.joined]));
  const one = (name: string): string => main.get(name) ?? name;
  return sharedIn(config, host, (a, b) => one(a) === one(b) || sameMachine(a, b));
}

/** Whether what is kept local stays off `host`'s copies: marked, a test pod, or a host no row names. */
export async function hostIsShared(host: string | null | undefined): Promise<boolean> {
  return await sharedHow(host) !== null;
}
