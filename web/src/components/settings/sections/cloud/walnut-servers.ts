/**
 * "Your Walnut runs on", the line at the top of Phones & Cloud (WalnutServersStrip.tsx): every
 * place this Walnut runs, in one line, above the tabs. Pure, so every shape is unit-tested (tests/web/walnut-servers.test.ts).
 *
 * 2026-11-18, the user: an address a replica server has "is not a separate link, more like under
 * general tab show the replica server we have". A server on an always-on host (it can carry the
 * tunnel's address, so a browser opens Walnut while this Mac sleeps) and the cloud companion are
 * copies of this Mac's Walnut, not ways of their own and not devices: they are listed here, each
 * once, by the name the person knows the machine by, above the ways to reach them.
 *
 *   This Mac           the main Walnut: tasks, notes and sessions live here
 *   Cloud companion    a copy in the cloud; the phone reaches it while this Mac sleeps
 *   <host>             a copy on that host, and the tunnel's address when it carries it
 *
 * Two config rows of one machine (a row found in ~/.ssh/config and the one the person named, which
 * reach one daemon: the server's `knownAs`) are one server, under the named row.
 */
import type { HostServerEntry } from '../host-servers-status';
import { localHostLabel, localHostWords } from '@/utils/host-display-label';
import { describeHostServer, hostServerUnanswered } from '../host-servers-status';
import { hostRowId } from '@/utils/host-settings-nav';

export interface WalnutServerRow {
  id: string;
  name: string;
  line: string;
  /** A few words beside the name in the overview strip ("main", the companion's address, "carries <tunnel>"). */
  short: string;
  dot: 'done' | 'pending' | 'action' | 'error';
  /** A Settings hash that opens its own settings (none for this Mac). */
  href?: string;
  /** Drawn as a link (the app's link colour): a machine's row in Remote Hosts, while this window is not at the main
   * Walnut (after a switch, at the old leader's window). Otherwise the name stays as it was. */
  link?: true;
}

export interface WalnutServersInput {
  /** The companion's address when this Mac is paired with one; null when there is none. */
  companion: { origin: string } | null;
  /** Why the companion did not answer (its half of the device list), if it did not. */
  companionError?: string | null;
  /** GET /api/host-servers `hosts`; null while it loads or on a server without it. */
  hosts: readonly HostServerEntry[] | null;
  /** The tunnel's name ("Tunnel", or the plugin's), for the host that carries its address. */
  tunnelTitle: string;
  /** The leader switch's part (experiment switchable_leader; null off, or before its read): leader/strip-leader.ts. */
  leader?: StripLeader | null;
}

/**
 * The main Walnut as the leader switch reads it: `name` its machine's name when this window is not at it (after a
 * switch, at the old leader's window: cloud-box), null at it ("This Mac"); `self` its own host row when it has one
 * (the new leader is a host of the old one's config: that row is the main row, never a second one); the host keeping
 * the standby copy, and whether its first copy is going there now (the old leader after a switch: "copying").
 */
export interface StripLeader {
  name: string | null;
  self?: string | null;
  standby: { host: string; copying: boolean } | null;
}

const bare = (url: string) => url.replace(/^https?:\/\//, '').replace(/\/$/, '');

/** A host that runs a server for this Walnut: its own switch, or it carries this Walnut's tunnel. */
// A host whose switch is off but runs the service without a copy (core/host-server/copyless.ts) runs one too.
const runsServer = (h: HostServerEntry) => h.settings.enabled || !!h.settings.carriesTunnel || h.view?.copyless === true;

/** The server's own row in Remote Hosts (core/hosts/fleet.ts LOCAL_HOST). */
const LOCAL_ROW = '__local__';

export function walnutServerRows(i: WalnutServersInput): WalnutServerRow[] {
  // The standby copy is going to this machine now (under either of its rows).
  const copying = (key: string, entries: readonly HostServerEntry[]) => {
    const sb = i.leader?.standby;
    return !!sb?.copying && (key === sb.host || entries.some((e) => e.hostKey === sb.host));
  };
  const elsewhere = i.leader?.name ?? null;
  // The tunnel's address of the server carrying it, when it is connected.
  const addressOf = (carrier: HostServerEntry | undefined) => {
    const tunnel = carrier?.view?.server?.expose;
    return carrier && tunnel?.state === 'connected' && tunnel.url
      ? ` ${i.tunnelTitle} opens this Walnut at ${bare(tunnel.url)}, also while ${localHostWords()} sleeps.`
      : carrier ? ` It carries ${i.tunnelTitle}'s address.` : '';
  };
  // The main Walnut's own machine as a host row (the new leader is a host of the old one's config): that row is the
  // main row, so its server is never listed again; a tunnel it carries is said on the main row.
  const self = i.leader?.self ?? null;
  const isSelf = (h: HostServerEntry) => !!self && (h.hostKey === self || h.knownAs?.hostKey === self);
  const selfCarrier = (i.hosts ?? []).find((h) => runsServer(h) && isSelf(h) && h.settings.carriesTunnel);
  const rows: WalnutServerRow[] = [{
    id: 'this-mac',
    name: elsewhere ?? localHostLabel(),
    // Away from it, each server below says what it keeps (the old leader holds no copy until it connects).
    line: `${elsewhere ? 'The main Walnut: your tasks, notes and sessions live there.' : 'The main Walnut: your tasks, notes and sessions live here, and every other server keeps a copy.'}${addressOf(selfCarrier)}`,
    short: 'main',
    dot: 'done',
    // Not this computer (the main Walnut moved): its row in Remote Hosts says where it runs. Its own host row is folded
    // into that row (leader/own-host-fold.ts), the tunnel's settings with it (OwnHostRowPart.tsx).
    ...(elsewhere || selfCarrier ? { href: `#${hostRowId(LOCAL_ROW)}` } : {}),
    ...(elsewhere ? { link: true as const } : {}),
  }];
  if (i.companion || i.companionError) {
    rows.push({
      id: 'companion',
      name: 'Cloud companion',
      line: i.companion && !i.companionError
        ? `At ${bare(i.companion.origin)}. Your phone reaches it from anywhere, also while ${localHostWords()} sleeps.`
        : 'Not answering right now; its tab says why.',
      short: i.companion && !i.companionError ? bare(i.companion.origin) : 'not answering',
      dot: i.companion && !i.companionError ? 'done' : 'action',
      href: '#cloud',
    });
  }
  // One machine, one row: a row that is another alias of a named one folds into it.
  const machines = new Map<string, { name: string; entries: HostServerEntry[] }>();
  for (const h of i.hosts ?? []) {
    if (!runsServer(h)) continue;
    // The main Walnut's own machine is the first row.
    if (isSelf(h)) continue;
    const key = h.knownAs?.hostKey ?? h.hostKey;
    const m = machines.get(key) ?? { name: h.knownAs?.label ?? h.label, entries: [] };
    if (!h.knownAs) m.name = h.label;
    m.entries.push(h);
    machines.set(key, m);
  }
  for (const [key, m] of machines) {
    // The state of the one that runs, else the first; the address of the one that carries the tunnel.
    const lead = m.entries.find((e) => e.view?.phase === 'running') ?? m.entries[0];
    // Running: just that (the Remote Hosts line goes on about where a browser on that host lands).
    const state = lead.view?.phase === 'running' && !lead.view.notice
      ? { text: lead.view.copyless ? 'Running, without a copy of your data.' : 'Running.', dot: 'done' as const }
      : describeHostServer(lead);
    const carrier = m.entries.find((e) => e.settings.carriesTunnel);
    const address = addressOf(carrier);
    rows.push({
      id: `host:${key}`,
      name: m.name,
      line: `${state.text}${address}`,
      short: carrier ? `carries ${i.tunnelTitle}` : copying(key, m.entries) ? 'copying'
        : state.dot === 'done' ? (lead.view?.copyless ? 'no copy' : 'a copy') : lead.view && hostServerUnanswered(lead.view) ? 'no answer now'
          : lead.view?.phase === 'checking' ? 'checking' : 'not running',
      dot: state.dot,
      // The row whose server this is: its switch and its tunnel's settings live there
      // (HostServersGroup.tsx reads one row's settings), not always the named twin's.
      href: `#${hostRowId((carrier ?? lead).hostKey)}`,
      ...(elsewhere ? { link: true as const } : {}),
    });
  }
  return rows;
}
