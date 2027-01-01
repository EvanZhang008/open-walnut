/**
 * The server's artifact rows, by place (a thread of a node, a task). The cards of one node ask in one
 * request however many are drawn, and a place hears only of its own rows. A card draws from the tasks
 * it has loaded until the answer lands, so a failed read costs it only what the page cannot know (who
 * made a link, one no longer among the task's tags); the next change of its links asks again.
 */
import { changeArtifacts, fetchArtifacts, fetchNodeArtifacts, type ArtifactPlace, type ArtifactRow, type ArtifactThread } from '@/api/artifacts';
import { log } from '@/utils/log';

export interface Served { rows: readonly ArtifactRow[]; threads?: readonly ArtifactThread[] }

const served = new Map<string, Served>();
const listeners = new Set<() => void>();
const asking = new Map<string, Promise<void>>();
/** Asked again while a read was under way: the running one may have missed the change. */
const again = new Set<string>();

export const placeKey = (p: ArtifactPlace): string => ('task' in p ? `task:${p.task}` : `${p.node}\n${p.thread}`);
export const servedOf = (key: string): Served | undefined => served.get(key);
export const subscribeArtifacts = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; };

/** What he has begun to type in a place's Add field, kept through any close of its list. */
export const addDrafts = new Map<string, string>();

const sameRows = (a: readonly ArtifactRow[], b: readonly ArtifactRow[]) => a.length === b.length && JSON.stringify(a) === JSON.stringify(b);

function keep(entries: Iterable<[string, Served]>): void {
  let moved = false;
  for (const [key, next] of entries) {
    const had = served.get(key);
    if (had && sameRows(had.rows, next.rows) && JSON.stringify(had.threads) === JSON.stringify(next.threads)) continue;
    served.set(key, next);
    moved = true;
  }
  if (moved) for (const fn of [...listeners]) fn();
}

/** One read at a time per name; asked meanwhile, it runs once more. */
function once(name: string, read: () => Promise<void>): void {
  if (asking.has(name)) { again.add(name); return; }
  // Asked by every card of a list in one frame: the read starts after the last of them.
  const run = Promise.resolve().then(() => { again.delete(name); return read(); })
    .catch((err: unknown) => log.warn('artifacts', 'artifacts read failed', { name, error: String(err) }))
    .finally(() => { asking.delete(name); if (again.delete(name)) once(name, read); });
  asking.set(name, run);
}

/** Every open thread of a node, for the heads of its cards. */
export const askNode = (node: string): void => once(`node ${node}`, async () => {
  const { threads } = await fetchNodeArtifacts(node);
  keep(Object.entries(threads).map(([thread, rows]) => [placeKey({ node, thread }), { rows }]));
});

export const askPlace = (place: ArtifactPlace): void => once(placeKey(place), async () => {
  const { artifacts, threads } = await fetchArtifacts(place);
  keep([[placeKey(place), { rows: artifacts, ...(threads ? { threads } : {}) }]]);
});

/** Add or take off a link; rejects with the server's words. */
export async function changePlace(place: ArtifactPlace, change: { add: string } | { remove: string }): Promise<readonly ArtifactRow[]> {
  const key = placeKey(place);
  const { artifacts } = await changeArtifacts(place, change);
  keep([[key, { rows: artifacts, ...(served.get(key)?.threads ? { threads: served.get(key)!.threads! } : {}) }]]);
  return artifacts;
}
