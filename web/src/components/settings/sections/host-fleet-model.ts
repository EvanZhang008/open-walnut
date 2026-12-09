/**
 * The words of a host's Details (HostFleetVitals.tsx): pure, so each rule has a
 * unit test (web/src/__tests__/host-fleet-model.test.ts). Every reading may be
 * missing; a missing one says why in plain words instead of a dash.
 */
import type { FleetBucket, FleetHost } from '@/api/hosts-fleet';
import { clockTime, fullTime, pointInTime, timeAgo } from '@/utils/time';
import { localHostLabel, localHostWords, serverMachineOr, thisMachineLabel } from '@/utils/host-display-label';

export interface FleetRow { key: string; label: string; value: string; tone?: 'good' | 'warn' | 'bad' | 'muted'; title?: string }

const GB = 1024 ** 3;

export function gb(bytes: number | null | undefined): string | null {
  if (typeof bytes !== 'number' || !(bytes > 0)) return null;
  const v = bytes / GB;
  return `${v >= 10 ? Math.round(v) : Math.round(v * 10) / 10} GB`;
}

export function pct(share: number | null | undefined, digits = 0): string | null {
  if (typeof share !== 'number' || !Number.isFinite(share)) return null;
  const f = 10 ** digits;
  return `${Math.round(share * 100 * f) / f}%`;
}

/** 13 d, 5 h, 20 min, 40 s. */
export function span(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s >= 2 * 86400) return `${Math.round(s / 86400)} d`;
  if (s >= 2 * 3600) return `${Math.round(s / 3600)} h`;
  if (s >= 120) return `${Math.round(s / 60)} min`;
  return `${s} s`;
}

/** Recorded minutes in words: minutes under an hour, hours under a day, then days (src/core/hosts/fleet-model.ts recordedSpan). */
export function recordedSpan(minutes: number): string {
  const m = Math.max(0, Math.round(minutes));
  if (m < 60) return m === 1 ? '1 minute' : `${m} minutes`;
  if (m < 1440) { const h = Math.round(m / 6) / 10; return h === 1 ? '1 hour' : `${h} hours`; }
  const d = Math.round(m / 144) / 10;
  return d === 1 ? '1 day' : `${d} days`;
}

export function usd(v: number): string {
  return `$${Math.round(v).toLocaleString('en-US')}`;
}

/**
 * The local machine's name from its own reading: "This Mac" on macOS, "This computer" on any other
 * system (core/own-machine.ts); with no reading, the server's own platform's (localHostLabel). Its name
 * instead for a window elsewhere after a leader switch (serverMachineOr).
 */
export function localMachineName(h: Pick<FleetHost, 'system' | 'capabilities'>): string {
  const os = h.capabilities?.os ?? (h.system?.platform === 'darwin' ? 'macos' : h.system?.platform ? 'other' : null);
  return os ? serverMachineOr(thisMachineLabel(os === 'macos' ? 'darwin' : os)) : localHostLabel();
}

/** How a host is connected, in the words its Connection row starts with. */
function kindLabel(kind: FleetHost['connection']['kind']): string {
  if (kind === 'local') return localHostLabel();
  if (kind === 'bridge') return `It connects in to ${localHostWords()}`;
  if (kind === 'door') return 'It dials in to this Walnut';
  return kind === 'ssh-tunnel' ? 'SSH tunnel' : 'Host network';
}

/** One cell per day: how much of the minutes the ledger covered the host was up. */
export function dayTone(b: FleetBucket): 'good' | 'warn' | 'bad' | 'none' {
  if (!b.minutes) return 'none';
  const share = b.up / b.minutes;
  return share >= 0.99 ? 'good' : share >= 0.9 ? 'warn' : 'bad';
}

/** Buckets end at the time of the reading, so a cell is named by the 24 hours (or the span) it ends. */
export function dayTitle(b: FleetBucket, bucketMinutes: number): string {
  const end = new Date(b.start + bucketMinutes * 60_000);
  const day = pointInTime(end);
  const head = `${span(bucketMinutes * 60_000)} to ${day}`;
  if (!b.minutes) return `${head}: no record yet`;
  return `${head}: up ${pct(b.up / b.minutes, 1)}, linked ${pct(b.linked / b.minutes, 1)}`;
}

/**
 * The reading is stale because the host did not answer (a live read past its deadline, or a
 * cached card whose last read failed), not only because the cached card is old: an old card
 * says its age in its own line ("Read 2 h ago"), and is no host to look at.
 */
export function notAnswering(h: FleetHost): boolean {
  return !!h.now?.stale && (h.readAt === undefined || !!h.readError);
}

export function statusKind(h: FleetHost): 'connected' | 'failed' | 'off' | 'warn' {
  if (h.connection.connected) return notAnswering(h) || h.connection.unstable ? 'warn' : 'connected';
  return h.connection.phase === 'failed' ? 'failed' : 'off';
}

/** A capability the host could not tell yet, named first so the reader sees which one. */
const UNKNOWN_WORDS: Record<string, string> = {
  ios: 'iOS: not reported yet',
  browser: 'browser: not reported yet',
  mcp: 'MCP servers: not reported yet',
  // Not the daemon's word: the uptime ledger needs a day before it can say.
  'always-on': 'always on: known after a day of uptime records',
};

/** What a task can use this host for (capabilities.ts on the server): iOS, the user's browser, tools, MCP servers. */
export function canDoRow(h: FleetHost): FleetRow | null {
  const c = h.capabilities;
  if (!c) return null;
  const parts: string[] = [];
  if (c.ios) parts.push(c.ios.runtimes.length ? `iOS (${c.ios.xcode}, ${c.ios.runtimes.join(', ')})` : `${c.ios.xcode}, no iOS simulator runtime`);
  const relayed = c.browsers.filter((b) => b.relay).map((b) => b.name);
  if (relayed.length) parts.push(`your browser (${relayed.join(', ')})`);
  if (c.alwaysOn) parts.push('always on');
  if (c.tags.includes('docker')) parts.push('docker');
  if (c.mcp.length) parts.push(`${c.mcp.length} MCP server${c.mcp.length === 1 ? '' : 's'}`);
  for (const t of c.declared) if (!['cloud', 'local', 'always-on'].includes(t)) parts.push(t);
  const unknown = c.unknown.filter((u) => u !== 'system').map((u) => UNKNOWN_WORDS[u] ?? `${u}: not reported yet`);
  const value = [...parts, ...unknown].join(', ') || 'Nothing beyond its system';
  const title = [
    c.tags.length ? `A task asks for a host by tag (host "@ios"). This one's tags: ${c.tags.join(', ')}` : '',
    c.mcp.length ? `MCP: ${c.mcp.map((m) => (m.plugin ? `${m.name} (${m.plugin})` : m.offered ? `${m.name} (offered to other hosts)` : m.name)).join(', ')}` : '',
    c.clis.length ? `Tools: ${c.clis.join(', ')}` : '',
  ].filter(Boolean).join('\n');
  return { key: 'can', label: 'Can do', value, tone: parts.length ? undefined : 'muted', ...(title ? { title } : {}) };
}

/**
 * The facts table under a host's Details. Each fact is said once on the page (2026-11-04 review:
 * the system line, sessions, spend and the reboot warning each showed two or three times): the
 * system is the Details' first line, CPU and memory are its rings, sessions and spend its two
 * numbers, a problem is its row's line or the Details' problem list, and Walnut on the host is in
 * "This host". What is left is said here.
 */
type FleetLauncher = NonNullable<NonNullable<FleetHost['daemon']>['launcher']>;

/**
 * The launcher on the Session helper row: a switch under way in the value, and in the tooltip the version
 * it runs, the one it goes back to, and its last put-back (in the value too while it is a day old).
 */
export function launcherWords(l: FleetLauncher | null | undefined, now: number): { value: string | null; title: string } {
  if (!l) return { value: null, title: '' };
  const r = l.lastRollback;
  const recent = r && now - r.at < 24 * 3_600_000;
  const phase = l.phase === 'trial' ? `trying ${l.current}`
    : l.phase === 'probation' ? `watching ${l.current}${l.watchedUntil ? ` until ${clockTime(l.watchedUntil)}` : ''} (goes back to ${l.good} if it fails)` : null;
  const value = phase ?? (recent ? `went back from ${r.from} ${timeAgo(new Date(r.at).toISOString(), { long: true, now })}` : null);
  const title = [
    `\nKept running by its launcher: runs ${l.current}, goes back to ${l.good} if a new version fails`,
    r ? `\nLast went back from ${r.from} on ${fullTime(r.at)}: ${r.reason}` : '',
  ].join('');
  return { value, title };
}

export function fleetRows(h: FleetHost, now: number): FleetRow[] {
  const rows: FleetRow[] = [];
  const can = canDoRow(h);
  if (can) rows.push(can);
  if (h.now) {
    const n = h.now;
    const parts = [span(n.uptimeSec * 1000), n.load ? `load ${n.load[0]}` : null].filter(Boolean);
    rows.push({ key: 'now', label: 'Up for', value: parts.join(', ') + (n.stale ? ` (last reading, ${timeAgo(new Date(n.at).toISOString(), { long: true, now })})` : ''), tone: n.stale ? 'muted' : undefined });
  } else {
    rows.push({ key: 'now', label: 'Up for', tone: 'muted', value: h.daemon && !h.daemon.vitals ? 'Its Walnut server is older than this view (it updates on the next connect)' : h.connection.connected ? 'No reading yet' : 'Not connected' });
  }
  const week = h.history?.windows.find((w) => w.days === 7);
  if (week && week.online !== null) {
    const days = week.minutes / 1440;
    const over = days >= 6.95 ? 'the last 7 days' : `the ${recordedSpan(week.minutes)} recorded`;
    const extra = [week.downs ? `${week.downs} down` : null, week.drops ? `${week.drops} link drops` : null, (week.daemonStarts ?? 0) > 1 ? `Walnut server started ${week.daemonStarts} times` : null].filter(Boolean);
    rows.push({ key: 'online', label: 'Online', value: `${pct(week.online, 1)} of ${over}` + (extra.length ? `, ${extra.join(', ')}` : ''), tone: week.online >= 0.99 ? 'good' : week.online >= 0.9 ? 'warn' : 'bad' });
  } else {
    rows.push({ key: 'online', label: 'Online', tone: 'muted', value: h.history ? 'Recording started; a share shows after the first minutes' : 'No record yet' });
  }
  const c = h.connection;
  // "SSH tunnel: connected 20 min, 38 ms" (the way first, then how it is going).
  const link = [c.connected ? (c.since ? `connected ${span(now - c.since)}` : 'connected') : c.phaseLabel, c.rttMs ? `${c.rttMs} ms` : null].filter(Boolean).join(', ');
  rows.push({
    key: 'connection', label: 'Connection',
    value: (link ? `${kindLabel(c.kind)}: ${link}` : kindLabel(c.kind))
      + (!c.connected && c.error ? ` (${c.error})` : ''),
    tone: c.connected ? undefined : 'bad',
  });
  // A host away keeps its system from its last reading here: its map node says only that it is away
  // (2026-11-22 UI audit), and this is where the node leads (a live host's card names it already).
  if (!c.connected && h.system?.os) {
    rows.push({ key: 'system', label: 'System', value: `${[h.system.os, h.system.arch].filter(Boolean).join(', ')} (last reading)`, tone: 'muted' });
  }
  if (h.daemon) {
    const d = h.daemon;
    // Not starting after a reboot is a problem, said once on its row or in the problem list.
    // How it starts (crontab, a systemd user service) is the server's word: kept for the tooltip.
    const reboot = !h.local && d.startsAfterReboot ? 'starts by itself after a reboot' : null;
    const launcher = launcherWords(d.launcher, now);
    const value = [d.version ? `build ${d.version.replace(/^walnut-daemon-/, '')}` : 'build not reported yet', reboot, launcher.value].filter(Boolean).join(', ');
    const how = !h.local && d.startsAfterReboot && d.reboot ? `\nAfter a reboot: ${d.reboot.replace(/`/g, '')}` : '';
    // One name everywhere: every machine runs one Walnut server (tests/docs/one-name-walnut-server.test.ts).
    // An install that runs only the part that keeps the sessions says so: the summary's "no Walnut server" is about it.
    const service = d.serves === 'walnut-serve';
    rows.push({
      key: 'daemon', label: service ? 'Walnut server' : 'Walnut (sessions only)', value: value.charAt(0).toUpperCase() + value.slice(1),
      title: `${service ? 'The one Walnut program on the host: it starts and keeps its sessions and answers for the host' : 'The Walnut program on the host that starts and keeps its sessions'}${how}${launcher.title}`,
    });
  }
  return rows;
}
