/**
 * The main Walnut (the leader) on Settings > Remote Hosts: one read of GET /api/leader-hosts for the page, kept
 * fresh while the page is open (every 15 s; every second while a readiness check runs, twice a second while a switch
 * does), and the row whose
 * readiness check is open. While a switch runs, a read that fails is kept (`failedSince`): from the switch stop on this
 * server no longer answers, and the page says it shows what it last heard. Rows read their part with useLeaderRow (HostRow.tsx); with the experiment off the server answers
 * `{ on: false }` and every row stays as it is.
 */
import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { fetchLeaderCheck, fetchLeaderHosts, lastLeaderHostsFacts, startLeaderCheck, type LeaderHostsFacts, type ReadinessCheck } from '@/api/leader-hosts';
import { log } from '@/utils/log';
import { usePageView } from '@/utils/view-memory';
import { localHostLabel, localHostWords } from '@/utils/host-display-label';
import { useServerPlatform } from '@/hooks/useHostDisplayLabel';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { elsewhereName, type Names } from './leader-hosts-model';

const READ_MS = 15_000;
const CHECK_READ_MS = 1_000;
/** While a switch runs: its handover, the one step a cancel is offered in, lasts a few seconds. */
const SWITCH_READ_MS = 500;
/** While a setup panel is open: its steps and the first copy move. */
const SETUP_READ_MS = 2_000;
/** The check shown while its start is asked for (never the last check's verdict in its place). */
const STARTING = 'starting';

export interface LeaderHostsValue {
  facts: LeaderHostsFacts | null;
  names: Names;
  /** The host row whose readiness check is open under it (one at a time). */
  open: string | null;
  setOpen: (host: string | null) => void;
  /** Start a readiness check of a host row (the running one of it is shown as it is). */
  check: (host: string) => Promise<void>;
  checkError: string | null;
  /** The host row whose setup panel is open under it (one at a time; it closes the readiness check). */
  setupOpen: string | null;
  /** Open a host's setup; from its Details, the Details close (the panel takes their place under the row). */
  openSetup: (host: string | null, o?: { fromDetails?: boolean }) => void;
  /** Read the page's facts again now: false when the read failed (the facts shown are the last ones). */
  refresh: () => Promise<boolean>;
  /** This page's reads fail since then (the server stopped for a switch, or the link is down); null while they answer. */
  failedSince: number | null;
  /** The page's clock (ms) while Walnut is down for a switch: it moves each second (the downtime is said); else null. */
  now: number | null;
  /** The ended switch whose view was closed (it shows again only for a new switch). */
  dismissedSwitch: string | null;
  dismissSwitch: (id: string | null) => void;
  /** The switch whose result ("Switched", under the main Walnut's row) was closed; kept with the page's view. */
  closedSwitched: string | null;
  closeSwitched: (id: string) => void;
}

const Ctx = createContext<LeaderHostsValue | null>(null);

const isStringOrNull = (v: unknown): v is string | null => v === null || typeof v === 'string';

/**
 * The page's names for the machines. A phone or a browser elsewhere is not "this computer": there the main Walnut's
 * machine is named (`elsewhere`). Built here, at module level, so the memo holding it keeps no render alive.
 */
function makeNames(labels: Record<string, string>, elsewhere: string | null): Names {
  return { local: elsewhere ?? localHostLabel(), localWords: elsewhere ?? localHostWords(), host: (alias: string) => labels[alias] ?? alias };
}

/** A check read back while a start is asked for: the last finished one is not shown in the starting one's place. */
function polled(f: LeaderHostsFacts | null, read: ReadinessCheck | null): LeaderHostsFacts | null {
  if (!f) return f;
  const starting = f.check?.id === STARTING ? f.check : null;
  const stale = !!starting && (!read || (!!read.finishedAt && read.startedAt < starting.startedAt));
  return stale ? f : { ...f, check: read };
}

export function LeaderHostsProvider({ labels, closeDetails, children }: { labels: Record<string, string>; /** Close the host Details open on the page. */ closeDetails?: () => void; children: ReactNode }) {
  const [facts, setFacts] = useState<LeaderHostsFacts | null>(null);
  const [open, setOpenState] = useState<string | null>(null);
  const [setupOpen, setSetupOpen] = useState<string | null>(null);
  const [checkError, setCheckError] = useState<string | null>(null);
  const [failedSince, setFailedSince] = useState<number | null>(null);
  const [dismissedSwitch, dismissSwitch] = useState<string | null>(null);
  const [closedSwitched, closeSwitched] = usePageView<string | null>('remote-hosts', 'leader.switchedClosed', null, isStringOrNull);
  // Set in the effect itself, so a second mount (StrictMode's in a dev build) reads again.
  const alive = useRef(false);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  // An older server has no such route (404): the page stays as it was and is not asked again.
  const [gone, setGone] = useState(false);
  // The facts as last drawn, for a start that must put the last check back when it fails.
  const drawn = useRef<LeaderHostsFacts | null>(null);
  drawn.current = facts;
  // "This Mac" or "This computer" follows the platform the server names.
  const platform = useServerPlatform();

  const read = useLeanCallback(async (): Promise<boolean> => {
    try {
      const f = await fetchLeaderHosts();
      // Reads overlap (the timer's and a press's): one the server began before the facts drawn now is older, never
      // drawn over them (within a minute: a server clock set back still reads).
      if (alive.current) { setFacts((cur) => (cur?.at && f.at && f.at < cur.at && cur.at - f.at < 60_000 ? cur : f)); setFailedSince(null); }
      return true;
    } catch (err) {
      const status = (err as { status?: number })?.status;
      if (status === 404 && alive.current) setGone(true);
      else if (alive.current) setFailedSince((t) => t ?? Date.now());
      log.debug('leader-hosts', 'read failed', { error: err instanceof Error ? err.message : String(err), status: status ?? null });
      return false;
    }
  }, []);

  const checking = !!facts?.check && !facts.check.finishedAt;
  // A switch under way (not ended): its steps move within seconds.
  // Fast only while its job runs: a stopped switch waits for a person, and Resume or Finish reads the page again at once.
  const switching = !!facts?.switch?.running && facts.switch.step !== 'done' && facts.switch.step !== 'rolled-back';
  useEffect(() => {
    void read();
  }, [read]);
  // While Walnut is down for a switch (its stop is recorded, or the reads fail from the stop on), the downtime the page
  // says moves each second.
  const sw = facts?.switch;
  const down = !!sw && sw.step !== 'done' && sw.step !== 'rolled-back' && (failedSince !== null || !!sw.stoppedAt);
  const [tick, setTick] = useState(() => Date.now());
  useEffect(() => {
    if (!down) return undefined;
    setTick(Date.now());
    const t = setInterval(() => setTick(Date.now()), 1_000);
    return () => clearInterval(t);
  }, [down]);
  const now = down ? tick : null;
  useEffect(() => {
    if (gone || (facts && !facts.on)) return undefined;
    const t = setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      if (checking) {
        void fetchLeaderCheck().then((r) => { if (alive.current) setFacts((f) => polled(f, r.check)); }, () => {});
      } else void read();
    }, switching ? SWITCH_READ_MS : checking ? CHECK_READ_MS : setupOpen ? SETUP_READ_MS : READ_MS);
    return () => clearInterval(t);
  }, [read, checking, switching, facts?.on, gone, setupOpen]);
  // A check that just finished: the whole page again (its verdict changes the line under Hosts).
  const wasChecking = useRef(false);
  useEffect(() => {
    if (wasChecking.current && !checking) void read();
    wasChecking.current = checking;
  }, [checking, read]);

  const check = useLeanCallback(async (host: string) => {
    setCheckError(null);
    const before = drawn.current?.check ?? null;
    // The panel says Checking at once, never the last check's verdict while the new one is asked for.
    if (!before || before.finishedAt) {
      const machine = drawn.current?.hosts?.[host]?.machine ?? '';
      setFacts((f) => (f ? { ...f, check: { id: STARTING, host, machine, startedAt: Date.now(), rows: [] } } : f));
    }
    try {
      const r = await startLeaderCheck(host);
      if (alive.current) setFacts((f) => (f ? { ...f, check: r.check } : f));
    } catch (err) {
      if (!alive.current) return;
      setCheckError(err instanceof Error ? err.message : String(err));
      setFacts((f) => (f && f.check?.id === STARTING ? { ...f, check: before } : f));
    }
  }, []);

  const setOpen = useLeanCallback((host: string | null) => {
    setOpenState(host);
    setCheckError(null);
    if (host) setSetupOpen(null);
  }, []);

  // Read at the call: the page's Details state changes under a callback made once.
  const closeDetailsRef = useRef(closeDetails);
  closeDetailsRef.current = closeDetails;
  const openSetup = useLeanCallback((host: string | null, o?: { fromDetails?: boolean }) => {
    setSetupOpen(host);
    if (!host) return;
    setOpenState(null);
    if (o?.fromDetails) closeDetailsRef.current?.();
    void read();
  }, []);

  // The main Walnut gone away while a panel was open (its Details, the check, the setup): the page reads only from
  // then on, so each closes; nothing reopens it until the leader answers again (no row menu meanwhile).
  const away = !!facts?.away;
  useEffect(() => {
    if (!away) return;
    setOpenState(null);
    setSetupOpen(null);
    closeDetailsRef.current?.();
  }, [away]);

  // Before this page's first answer, the window's last one names the machine (Phones & Cloud read it moments ago).
  const elsewhere = elsewhereName(facts ?? lastLeaderHostsFacts(), labels);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `platform`: the local name reads it
  const names = useMemo<Names>(() => makeNames(labels, elsewhere), [labels, elsewhere, platform]);
  const value = useMemo<LeaderHostsValue>(
    () => ({ facts, names, open, setOpen, check, checkError, setupOpen, openSetup, refresh: read, failedSince, now, dismissedSwitch, dismissSwitch, closedSwitched, closeSwitched }),
    [facts, names, open, setOpen, check, checkError, setupOpen, openSetup, read, failedSince, now, dismissedSwitch, closedSwitched, closeSwitched],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/** The name of the server's own machine row when the caller is not at it (elsewhereName), else null: the row keeps its own. */
export function useLeaderLocalName(): string | null {
  const ctx = useContext(Ctx);
  const f = ctx?.facts ?? lastLeaderHostsFacts();
  return ctx && f && elsewhereName(f, {}) !== null ? ctx.names.local : null;
}

/** The page's leader facts, or null outside Remote Hosts (or before its first read). */
export function useLeaderHosts(): LeaderHostsValue | null {
  return useContext(Ctx);
}

/**
 * The page holds a follower's answer while the main Walnut is away (the cloud companion's, api/leader-hosts.ts
 * `away`): it reads only, so Add host and every row's action and menu are not drawn (design section 11).
 */
export function useLeaderAway(): boolean {
  return !!useLeaderHosts()?.facts?.away;
}
