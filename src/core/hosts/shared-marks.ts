/**
 * The machines `shared_hosts` marks, each by the name its row has; undefined when the setting is not there.
 * The file is written by hand too, and a mark that is not understood is a mark, since a copy cannot be taken
 * back: only `false` and nothing are off, a list or a bare name marks what it names (in any letter case), and
 * a value that names no machine (`shared_hosts: yes`) marks them all. getConfig answers with this, so the
 * settings page shows what counts.
 */
import type { Config } from '../types.js';
import { CLOUD_BOX_HOST_ALIAS } from './cloud-box-host.js';

export function marksOf(raw: unknown, hosts: Config['hosts']): Record<string, boolean> | undefined {
  if (raw === undefined) return undefined;
  const rows = Object.keys(hosts ?? {});
  const marked = new Set<string>();
  const named = (name: string): string[] => {
    const key = name.trim();
    if (rows.includes(key)) return [key];
    const other = rows.filter((row) => row.toLowerCase() === key.toLowerCase());
    return other.length ? other : [key];
  };
  const add = (names: readonly string[]): void => { for (const name of names) marked.add(name); };
  const read = (value: unknown, inList: boolean): void => {
    if (value === undefined || value === null || value === false || value === '') return;
    if (typeof value === 'string' && (inList || named(value).some((name) => rows.includes(name)))) add(named(value));
    else if (Array.isArray(value) && !inList) for (const item of value) read(item, true);
    else if (typeof value === 'object' && !Array.isArray(value)) {
      for (const [name, on] of Object.entries(value)) if (on !== false && on !== null && on !== undefined) add(named(name));
    } else add([...rows, CLOUD_BOX_HOST_ALIAS]);
  };
  read(raw, false);
  return Object.fromEntries([...marked].map((name) => [name, true]));
}
