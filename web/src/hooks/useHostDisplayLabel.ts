/**
 * The display name of an exec host alias, live: it follows a rename in Settings
 * (the host status push) and never shows an internal alias (the cloud box's
 * `__cloudbox__` reads "Cloud"). Every surface that names a session's or a
 * file's host renders this, never the raw `host` field
 * (tests/web/host-alias-render-ratchet.test.ts).
 *
 * Reads the host status store and the server's platform directly, each with a
 * server snapshot as well: a card rendered outside the browser (renderToString)
 * names its host too, where useHostStatus has no server snapshot and throws.
 */
import { useCallback, useSyncExternalStore } from 'react';
import { getAllHostStatus, getHostStatus, subscribeHostStatus } from '@/hooks/useHostStatus';
import { hostDisplayLabel, hostRoute, serverWordsKey, subscribeServerPlatform, type HostRoute } from '@/utils/host-display-label';

/**
 * The platform of the server's own machine (utils/host-display-label.ts getServerPlatform), live:
 * the ONE subscription behind every word for that machine ("this Mac", "this computer", or its name
 * after a leader switch). The server names its platform on its first config answer, so a component
 * that shows those words, itself or through a model or copy function, calls this (or a hook built on
 * it) and draws again then; a value it memoizes from them lists the result in its deps
 * (tests/web/server-platform-render-guard.test.ts). The result is serverWordsKey: the platform, with
 * the machine's name added once a switch names it, so a dep changes with either; never read it as a
 * platform (getServerPlatform is that).
 */
export function useServerPlatform(): string {
  return useSyncExternalStore(subscribeServerPlatform, serverWordsKey, serverWordsKey);
}

/** One host's name. No host, or `__local__`, is the server's machine ("This Mac", "This computer"). */
export function useHostDisplayLabel(alias: string | null | undefined): string {
  const remote = alias && alias !== '__local__' ? alias : null;
  const read = () => (remote ? getHostStatus(remote)?.label : undefined);
  const label = useSyncExternalStore(subscribeHostStatus, read, read);
  useServerPlatform();
  return hostDisplayLabel(alias, label);
}

/** For a list of rows on different hosts: one subscription, a name for any alias. */
export function useHostDisplayLabels(): (alias: string | null | undefined) => string {
  const all = useSyncExternalStore(subscribeHostStatus, getAllHostStatus, getAllHostStatus);
  const platform = useServerPlatform();
  return useCallback(
    (alias: string | null | undefined) => hostDisplayLabel(alias, alias ? (all.find((s) => s.host === alias) ?? getHostStatus(alias))?.label : undefined),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `platform`: the local name reads it
    [all, platform],
  );
}

/** How this machine reaches one host (utils/host-display-label.ts hostRoute), live. */
export function useHostRoute(alias: string | null | undefined): HostRoute {
  const remote = alias && alias !== '__local__' ? alias : null;
  const read = () => hostRoute(remote, remote ? getHostStatus(remote) : undefined);
  return useSyncExternalStore(subscribeHostStatus, read, read);
}

/** One reader per status snapshot, built outside any render (it keeps no render alive). */
const routeReaders = new WeakMap<object, (alias: string | null | undefined) => HostRoute>();
function routeReaderOf(all: ReturnType<typeof getAllHostStatus>): (alias: string | null | undefined) => HostRoute {
  let reader = routeReaders.get(all);
  if (!reader) {
    reader = (alias) => hostRoute(alias, alias ? all.find((s) => s.host === alias) : undefined);
    routeReaders.set(all, reader);
  }
  return reader;
}

/** hostRoute for any alias, from one subscription (a list of rows on different hosts); the same function while the statuses are. */
export function useHostRoutes(): (alias: string | null | undefined) => HostRoute {
  return routeReaderOf(useSyncExternalStore(subscribeHostStatus, getAllHostStatus, getAllHostStatus));
}
