/**
 * This machine's own host row, folded into This Mac on Settings > Remote Hosts.
 *
 * The machine that leads keeps a `hosts.<key>` row naming itself (key: its host_key, else its id): a switch away needs
 * it, because the next main Walnut reaches this machine by it. config.yaml keeps the row as it is; the page does not
 * draw it as a machine of its own (that would list this machine twice, in the rows, the Overview and the map). The
 * server names the row in GET /api/leader-hosts (`here.host`); an older server names none, and then nothing folds.
 */
import type { LeaderHostsFacts } from '@/api/leader-hosts';

export const OWN_ROW_PART_TITLE = 'Reached from other machines';
export const OWN_ROW_REASON = 'Kept for a switch: the next main Walnut reaches this machine by it.';
/** A machine that joined with a link: no address of its own to show or edit here. */
export const OWN_ROW_JOINED = 'Joined with a link';
/** The part with the Walnut that row runs and its tunnel. */
export const OWN_ROW_SERVER_TITLE = 'Walnut and tunnel';

/** The key of the row to fold, or null: the experiment off, a server where the main Walnut is away, no row, or an older server. */
export function ownRowKeyOf(facts: LeaderHostsFacts | null): string | null {
  return facts?.on && !facts.away ? facts.here?.host || null : null;
}

/**
 * The key the page folds, or null: the own row, only while This Mac's row is drawn (its Details hold the folded row's
 * part; with no fleet answer yet, or a failed one, the row stays as it is) and the row is one of the page's (a saved
 * SSH row or a joined machine).
 */
export function foldKeyOf(own: string | null, o: { localShown: boolean; saved: readonly { alias: string }[]; machines: readonly { host: string }[] }): string | null {
  if (!own || !o.localShown) return null;
  return o.saved.some((h) => h.alias === own) || o.machines.some((m) => m.host === own) ? own : null;
}

/** The fleet's view without the folded card: its cards, the shown ones, and "Reading N more hosts" not waiting for it. */
export function foldFleetView<F extends { host: string }, V extends { hosts: F[] | null; shown: F[]; pending: number }>(v: V, own: string | null): V {
  if (!own || !v.hosts?.some((h) => h.host === own)) return v;
  const unread = !v.shown.some((h) => h.host === own);
  return { ...v, hosts: v.hosts.filter((h) => h.host !== own), shown: v.shown.filter((h) => h.host !== own), pending: Math.max(0, v.pending - (unread ? 1 : 0)) };
}

/** The lists of the page with the own row left out of each (a list that does not hold it comes back as it is). */
export function foldOwnRow<S extends { alias: string }, M extends { host: string }, F extends { host: string }>(
  own: string | null,
  lists: { saved: readonly S[]; machines: readonly M[]; shown: readonly F[] },
): { saved: S[]; machines: M[]; shown: F[] } {
  if (!own) return { saved: [...lists.saved], machines: [...lists.machines], shown: [...lists.shown] };
  return {
    saved: lists.saved.filter((h) => h.alias !== own),
    machines: lists.machines.filter((m) => m.host !== own),
    shown: lists.shown.filter((h) => h.host !== own),
  };
}

/** `user@hostname:port`, the parts the row has; empty when it has no hostname. An IPv6 address with a port is bracketed. */
export function ownRowAddress(h: { hostname: string; user?: string; port?: number | string }): string {
  const host = h.hostname.trim();
  if (!host) return '';
  const user = h.user?.trim();
  const port = h.port === undefined || h.port === '' ? '' : String(h.port);
  const shown = port && host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
  return `${user ? `${user}@` : ''}${shown}${port ? `:${port}` : ''}`;
}

/** The row a request for host `alias` lands on (an Open Settings, a map node): the row it is folded into, if it is. */
export function landingAlias(alias: string, foldedInto: { key: string; into: string } | null | undefined): string {
  return foldedInto && alias === foldedInto.key ? foldedInto.into : alias;
}
