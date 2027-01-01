/**
 * Settings > Remote Hosts: the per-host settings every host's "This host" part reads (its
 * Details, HostThisPart.tsx), read once for the page: Walnut on each host (GET /api/host-servers),
 * which tasks from other hosts may use it (/api/v1/host-exec), which secrets are copied there
 * (/api/v1/secrets, also More settings' Secrets list), and its session limit (config.yaml's
 * session_limits, which the section's editor saves with the hosts). 2026-11-04 review: one host's settings sat
 * in its row, its menu, its Details and four groups under More settings; now they live with the
 * host. The provider holds the reads and renders its children unchanged, so a poll re-renders only
 * the parts that read it, never the section's auto-saving editor.
 *
 * Polling: Walnut on a host every 3 s while one is being set up and every 30 s once settled (and
 * at once when the hosts in config.yaml change), grants and secrets every 30 s; never while the
 * tab is hidden.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { localHostLabel } from '@/utils/host-display-label';
import { useServerPlatform } from '@/hooks/useHostDisplayLabel';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import type { Config } from '@open-walnut/core';
import { apiGet, apiPut } from '@/api/client';
import { updateConfigKeys } from '@/api/config';
import { allowExecGrant, fetchExecGrants, revokeExecGrant, setExecHostClosed, type ExecDenied, type ExecGrant } from '@/api/host-exec';
import { deleteSecret, fetchSecrets, saveSecret, type FleetSecret, type SecretChange } from '@/api/secrets';
import { log } from '@/utils/log';
import { saveErrorMessage } from '../settings-pane-context';
import { describeExpose } from './cloud/browser-access-status';
import { describeHostServer, hostServersPollMs, type HostCopyChoice, type HostServerEntry, type HostServersResponse } from './host-servers-status';

const SERVERS = '/api/host-servers';
const REFRESH_MS = 30_000;

export interface ExposePatch { enabled?: boolean; provider?: string; options?: Record<string, string> }

export interface HostServers {
  data: HostServersResponse | null;
  /** The host whose write runs now. */
  busy: string | null;
  errors: Record<string, string>;
  optionErrors: Record<string, Record<string, string>>;
  setOptionError: (hostKey: string, key: string, message: string | null) => void;
  /** Runs one change; true when it was saved. `optionKey` names the tunnel option it saves, if any. */
  call: (hostKey: string, run: () => Promise<{ host: HostServerEntry | null }>, optionKey?: string) => Promise<boolean>;
  write: (hostKey: string, body: { enabled?: boolean; expose?: ExposePatch; copies?: Partial<HostCopyChoice> }, optionKey?: string) => Promise<boolean>;
  /** Option fields being typed in, per host: a poll must not overwrite them. */
  drafts: Record<string, Record<string, string>>;
  setDrafts: (update: (prev: Record<string, Record<string, string>>) => Record<string, Record<string, string>>) => void;
}

export interface ExecGrants {
  grants: ExecGrant[] | null;
  denied: ExecDenied[];
  closed: string[];
  /** A grant id or `<task>:<host>` whose write runs now. */
  busy: string | null;
  error: { host: string; text: string } | null;
  revoke: (g: ExecGrant) => Promise<void>;
  allow: (d: ExecDenied) => Promise<void>;
  toggleHost: (host: string, open: boolean) => Promise<void>;
}

export interface Secrets {
  state: { active: boolean; secrets: FleetSecret[] } | null;
  load: () => Promise<void>;
  save: (name: string, change: SecretChange) => Promise<void>;
  remove: (name: string) => Promise<void>;
  /** A secret whose copy to a host is being changed from that host's part: `<secret>:<host>`. */
  busy: string | null;
  setBusy: (key: string | null) => void;
}

export interface SessionLimits {
  /** config.session_limits as typed, keyed by alias ('local' for this Mac). */
  values: Record<string, string | number>;
  set: (update: (prev: Record<string, string | number>) => Record<string, string | number>) => void;
}

export interface SharedHosts {
  /** Whether other people use this machine too (config.shared_hosts). */
  on: (host: string) => boolean;
  /** Marked, and copies of local tasks are still on it: it was away, or the next round has not gone yet. */
  holds: (host: string) => boolean;
  /** Marks that name no machine of this page (a name typed wrong in config.yaml). */
  unknown: string[];
  set: (host: string, on: boolean) => Promise<void>;
  busy: string | null;
  error: { host: string; text: string } | null;
}

export interface HostSettings {
  servers: HostServers;
  exec: ExecGrants;
  secrets: Secrets;
  limits: SessionLimits;
  shared: SharedHosts;
  /** Each host's name as the list shows it (This Mac for `__local__`). */
  label: (host: string) => string;
}

const Ctx = createContext<HostSettings | null>(null);

export function useHostSettings(): HostSettings | null {
  return useContext(Ctx);
}

function useServers(hosts: Config['hosts']): HostServers {
  const [data, setData] = useState<HostServersResponse | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  // Refused tunnel option saves, per host and option: each shown under its option, whose box keeps
  // the typed value, until that option is saved or put back. No other write clears one.
  const [optionErrors, setOptionErrors] = useState<Record<string, Record<string, string>>>({});
  const [drafts, setDrafts] = useState<Record<string, Record<string, string>>>({});
  const readSeq = useRef(0);
  const setOptionError = useCallback((hostKey: string, key: string, message: string | null) =>
    setOptionErrors((prev) => {
      if (message === null && !prev[hostKey]?.[key]) return prev;
      const next = { ...(prev[hostKey] ?? {}) };
      if (message === null) delete next[key];
      else next[key] = message;
      return { ...prev, [hostKey]: next };
    }), []);

  const load = useCallback(async () => {
    const seq = ++readSeq.current;
    try {
      const res = await apiGet<HostServersResponse>(SERVERS, undefined, { timeoutMs: 10_000, quietStatuses: [404] });
      if (seq === readSeq.current) setData(res);
    } catch (err) {
      log.warn('settings', 'host server state read failed', { error: String(err) });
    }
  }, []);
  const hostsKey = JSON.stringify(hosts ?? {});
  useEffect(() => { void load(); }, [load, hostsKey]);
  const interval = hostServersPollMs(data);
  useEffect(() => {
    const timer = setInterval(() => { if (!document.hidden) void load(); }, interval);
    return () => clearInterval(timer);
  }, [interval, load]);

  const call = useCallback(async (hostKey: string, run: () => Promise<{ host: HostServerEntry | null }>, optionKey?: string): Promise<boolean> => {
    setBusy(hostKey);
    setErrors((prev) => { const next = { ...prev }; delete next[hostKey]; return next; });
    readSeq.current++;
    try {
      const res = await run();
      if (res.host) { const h = res.host; setData((prev) => (prev ? { ...prev, hosts: prev.hosts.map((x) => (x.hostKey === h.hostKey ? h : x)) } : prev)); }
      if (optionKey) setOptionError(hostKey, optionKey, null);
      return true;
    } catch (err) {
      log.warn('settings', 'host server setting not saved', { hostKey, optionKey, error: saveErrorMessage(err) });
      if (optionKey) setOptionError(hostKey, optionKey, saveErrorMessage(err));
      else setErrors((prev) => ({ ...prev, [hostKey]: saveErrorMessage(err) }));
      return false;
    } finally {
      setBusy(null);
      void load();
    }
  }, [load, setOptionError]);
  const write = useCallback((hostKey: string, body: { enabled?: boolean; expose?: ExposePatch; copies?: Partial<HostCopyChoice> }, optionKey?: string) =>
    call(hostKey, () => apiPut<{ host: HostServerEntry | null }>(`${SERVERS}/${encodeURIComponent(hostKey)}`, body), optionKey), [call]);
  return { data, busy, errors, optionErrors, setOptionError, call, write, drafts, setDrafts };
}

/**
 * Whether a read may put what it read on screen: no write of its kind ran when it was sent, none
 * began since, and none runs now (a read sent while a write ran can carry the state from before
 * it, answered after it).
 */
export function readStillCurrent(sent: { seq: number; inFlight: number }, now: { seq: number; inFlight: number }): boolean {
  return sent.inFlight === 0 && sent.seq === now.seq && now.inFlight === 0;
}

function useExec(): ExecGrants {
  const [grants, setGrants] = useState<ExecGrant[] | null>(null);
  const [denied, setDenied] = useState<ExecDenied[]>([]);
  const [closed, setClosed] = useState<string[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<ExecGrants['error']>(null);
  // Switch writes in order: only the newest answer is shown, and a read that began before a
  // write (or while one is in flight) never puts an older stop back on screen. Checked when the
  // read starts AND when it lands (2026-11-05: a read sent while a switch's write ran, answered
  // after it, put Off back on screen for a moment, and the rows under it jumped mid-click).
  const switchSeq = useRef(0);
  const switchesInFlight = useRef(0);
  // The same for Revoke and Allow: a read from before one landed never puts the old list back.
  const grantSeq = useRef(0);
  const grantsInFlight = useRef(0);
  const load = useCallback(async () => {
    const switches = { seq: switchSeq.current, inFlight: switchesInFlight.current };
    const grantWrites = { seq: grantSeq.current, inFlight: grantsInFlight.current };
    try {
      const r = await fetchExecGrants();
      if (readStillCurrent(grantWrites, { seq: grantSeq.current, inFlight: grantsInFlight.current })) {
        setGrants(r.grants);
        setDenied(r.denied ?? []);
      }
      if (readStillCurrent(switches, { seq: switchSeq.current, inFlight: switchesInFlight.current })) setClosed(r.closedHosts ?? []);
    } catch (err) {
      log.warn('settings', 'host exec grants read failed', { error: String(err) });
    }
  }, []);
  useEffect(() => {
    void load();
    const timer = setInterval(() => { if (!document.hidden) void load(); }, REFRESH_MS);
    return () => clearInterval(timer);
  }, [load]);
  const revoke = useCallback(async (g: ExecGrant) => {
    setBusy(g.id);
    setError(null);
    grantSeq.current += 1;
    grantsInFlight.current += 1;
    try {
      await revokeExecGrant(g.id);
      setGrants((prev) => (prev ? prev.filter((x) => x.id !== g.id) : prev));
      log.info('settings', 'host exec grant revoked', { grantId: g.id, taskId: g.taskId, host: g.host });
    } catch (err) {
      setError({ host: g.host, text: `Could not revoke: ${err instanceof Error ? err.message : String(err)}` });
    } finally {
      grantsInFlight.current -= 1;
      setBusy(null);
    }
  }, []);
  const allow = useCallback(async (d: ExecDenied) => {
    setBusy(`${d.taskId}:${d.host}`);
    setError(null);
    grantSeq.current += 1;
    grantsInFlight.current += 1;
    let allowed = false;
    try {
      await allowExecGrant(d.taskId, d.host);
      allowed = true;
      log.info('settings', 'host exec grant allowed after a deny', { taskId: d.taskId, host: d.host });
    } catch (err) {
      setError({ host: d.host, text: `Could not allow: ${err instanceof Error ? err.message : String(err)}` });
    } finally {
      grantsInFlight.current -= 1;
    }
    // Read once the write landed (a read begun while it ran would be refused above).
    try {
      if (allowed) await load();
    } finally {
      setBusy(null);
    }
  }, [load]);
  const toggleHost = useCallback(async (host: string, open: boolean) => {
    const seq = ++switchSeq.current;
    switchesInFlight.current += 1;
    setError(null);
    setClosed((prev) => (open ? prev.filter((h) => h !== host) : [...new Set([...prev, host])]));
    try {
      const r = await setExecHostClosed(host, !open);
      if (seq === switchSeq.current) setClosed(r.closedHosts);
      log.info('settings', 'host exec host switch', { host, open });
    } catch (err) {
      setError({ host, text: `Could not change it: ${err instanceof Error ? err.message : String(err)}` });
    } finally {
      switchesInFlight.current -= 1;
      // The last write settled: read the server's word once, whatever order the answers came in.
      if (switchesInFlight.current === 0) void load();
    }
  }, [load]);
  return { grants, denied, closed, busy, error, revoke, allow, toggleHost };
}

function useSecretsData(): Secrets {
  const [state, setState] = useState<Secrets['state']>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const load = useCallback(async () => {
    try {
      setState(await fetchSecrets());
    } catch (err) {
      log.warn('settings', 'secrets read failed', { error: String(err) });
    }
  }, []);
  useEffect(() => {
    void load();
    const timer = setInterval(() => { if (!document.hidden) void load(); }, REFRESH_MS);
    return () => clearInterval(timer);
  }, [load]);
  const save = useCallback(async (name: string, change: SecretChange) => {
    await saveSecret(name, change);
    log.info('settings', 'secret saved', { name, hosts: change.hosts, rotated: !!change.value });
    await load();
  }, [load]);
  const remove = useCallback(async (name: string) => {
    const r = await deleteSecret(name);
    log.info('settings', 'secret deleted', { name, pending: r.pending });
    await load();
  }, [load]);
  return { state, load, save, remove, busy, setBusy };
}

/** One switch per host, each written alone. A flip shows at once and goes back, with why, when the save is refused. */
function useShared(saved: Config['shared_hosts'], hosts: Config['hosts']): SharedHosts {
  const held = useLocalHeld(saved);
  const [flipped, setFlipped] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<SharedHosts['error']>(null);
  // A read of the settings is the truth again.
  useEffect(() => setFlipped({}), [saved]);
  const set = useLeanCallback(async (host: string, on: boolean) => {
    setBusy(host);
    setError(null);
    setFlipped((prev) => ({ ...prev, [host]: on }));
    try {
      await updateConfigKeys('shared_hosts', { [host]: on || undefined });
    } catch (err) {
      setFlipped((prev) => ({ ...prev, [host]: !on }));
      setError({ host, text: `Could not change it: ${err instanceof Error ? err.message : String(err)}` });
    } finally {
      setBusy(null);
    }
  }, []);
  const on = useLeanCallback((host: string) => flipped[host] ?? saved?.[host] === true, [flipped, saved]);
  const holds = useLeanCallback((host: string) => on(host) && held.includes(host), [on, held]);
  const unknown = useMemo(() => unknownMarks(saved, hosts).filter(on), [saved, hosts, on]);
  return useMemo(() => ({ on, holds, unknown, set, busy, error }), [on, holds, unknown, set, busy, error]);
}

/** This machine and the cloud companion's box have no row of their own (src/core/hosts/cloud-box-host.ts). */
const OWN_MACHINES = new Set(['__local__', '__cloudbox__']);

/** The marks no host goes by: the server answers each other mark by the names of its machine's rows (core/hosts/shared-host.ts). */
export function unknownMarks(saved: Config['shared_hosts'], hosts: Config['hosts']): string[] {
  return Object.keys(saved ?? {}).filter((name) => !OWN_MACHINES.has(name) && !Object.hasOwn(hosts ?? {}, name)).sort();
}

const HELD_AGAIN_MS = 10_000;

/** The marked machines that still hold copies of local tasks, read again while there is one. */
function useLocalHeld(saved: Config['shared_hosts']): string[] {
  const [held, setHeld] = useState<string[]>([]);
  const marked = Object.keys(saved ?? {}).sort().join('\n');
  useEffect(() => {
    if (!marked) { setHeld([]); return; }
    let over = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = async (): Promise<void> => {
      let next: string[] | null = null;
      try {
        // The companion's own console keeps no follower's copies and answers 404: nothing to say there.
        next = (await apiGet<{ localHeld?: string[] }>('/api/replicas/status', undefined, { timeoutMs: 10_000, quietStatuses: [404] })).localHeld ?? [];
      } catch (err) {
        if ((err as { status?: unknown } | null)?.status === 404) return;
        log.warn('settings', 'which machines still hold local tasks could not be read', { error: String(err) });
      }
      if (over) return;
      if (next) setHeld(next);
      if (!next || next.length) timer = setTimeout(() => void read(), HELD_AGAIN_MS);
    };
    void read();
    return () => { over = true; clearTimeout(timer); };
  }, [marked]);
  return held;
}

export function HostSettingsProvider({ hosts, labels, limits, onLimits, sharedHosts, children }: {
  hosts: Config['hosts'];
  labels: Record<string, string>;
  limits: SessionLimits['values'];
  onLimits: SessionLimits['set'];
  sharedHosts?: Config['shared_hosts'];
  children: ReactNode;
}) {
  const servers = useServers(hosts);
  const exec = useExec();
  const secrets = useSecretsData();
  const shared = useShared(sharedHosts, hosts);
  const labelsKey = JSON.stringify(labels);
  const platform = useServerPlatform();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const label = useCallback((host: string) => (host === '__local__' || host === 'local' ? localHostLabel() : labels[host] || host), [labelsKey, platform]);
  const limitsValue = useMemo(() => ({ values: limits, set: onLimits }), [limits, onLimits]);
  const value = useMemo(() => ({ servers, exec, secrets, limits: limitsValue, shared, label }), [servers, exec, secrets, limitsValue, shared, label]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/**
 * Why a host's own settings need a look, if they do: Walnut on it stopped or runs an older build,
 * its tunnel failed, or a secret could not be copied there. The row counts it with the rest
 * (HostRow.tsx), so the page has one count.
 */
export function useHostSettingsLook(host: string | undefined): string | null {
  const ctx = useContext(Ctx);
  if (!ctx || !host) return null;
  const entry = ctx.servers.data?.hosts.find((h) => h.hostKey === host);
  if (entry && hostServerLook(entry, !!ctx.servers.errors[host])) return hostServerLookWords(entry, ctx.servers.errors[host]);
  const stuck = (ctx.secrets.state?.secrets ?? []).find((s) => !s.deletedAt && s.hosts.includes(host) && !!s.copies[host]?.error);
  // This Mac keeps the secret either way: what is stuck is giving it to its sessions.
  if (stuck) {
    const why = stuck.copies[host]!.error;
    return host === '__local__'
      ? `Sessions here do not get the secret ${stuck.name} yet: ${why}. Details, This host has it.`
      : `The secret ${stuck.name} is not copied here yet: ${why}. Details, This host has it.`;
  }
  return null;
}

/**
 * What needs a look about Walnut on a host, in its own words (2026-11-05 review: the row said
 * only "Walnut on this host needs a look: see Details", never what).
 */
export function hostServerLookWords(entry: HostServerEntry, error?: string | null): string {
  const v = entry.view;
  const where = 'The fix is under This host, in Details.';
  if (error) return `Walnut on this host: ${error.replace(/[.\s]+$/, '')}. ${where}`;
  if (v?.phase === 'running' && v.notice) return `Walnut on this host: ${v.notice.replace(/[.\s]+$/, '')}. ${where}`;
  // A link failure is no word that it stopped (status-unanswered.ts): its own sentence says what is known.
  if (v?.phase === 'error' && v.unanswered) return `Walnut on this host${v.message ? `: ${v.message.replace(/[.\s]+$/, '')}` : ' is not answering right now'}. ${where}`;
  if (v?.phase === 'error') return `Walnut on this host stopped${v.message ? `: ${v.message.replace(/[.\s]+$/, '')}` : ''}. ${where}`;
  return `Walnut on this host cannot be opened from anywhere: its tunnel is down. ${where}`;
}

/** Walnut on a host offers a retry (it stopped, or runs an older build), or its tunnel does. */
export function hostServerLook(entry: HostServerEntry, hasError: boolean): boolean {
  if (!entry.settings.enabled) return false;
  // A host on by default that cannot run one well (its memory, its disk, no build for it) is no problem to fix.
  if (entry.view?.phase === 'not-eligible') return hasError;
  return describeHostServer(entry).retry || (entry.settings.expose.enabled && describeExpose(entry.view?.server?.expose ?? null, '').retry) || hasError;
}
