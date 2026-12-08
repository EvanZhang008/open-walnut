/**
 * The cross-machine rehearsal's world (docs/reference/leader-switch.md, "Rehearsal (a)" and "(b)"): three
 * "machines", each its own folder used as HOME, its own machine id, its own daemon dir and its own REAL daemon (the
 * built standalone twin, the one its server adopts as its own):
 *
 *   A, B     dev boxes that can lead: real, non-ephemeral servers (machine-server.ts). Each reaches
 *            the other machines' daemons only on loopback ports (daemon-routes.ts), each port a
 *            silent-link proxy the test cuts or slows. A's link to B's daemon is the copy link.
 *   H        a third host: only a daemon, where a session runs (the mock Claude CLI)
 *
 * The witnesses are the lead's layout: each dev box's own service and the companion.
 *
 *   w-a      on machine A: A's own server serves its direct door (after a switch, the handed-over
 *            standby of A's home does)
 *   w-b      on machine B: a real host replica on B (`walnut web --replica`, witness-door on) serves
 *            its direct door; in rehearsal (a) A also reaches it over its link to B's host service (way c, a
 *            witness machine on B's state root)
 *   w-k      the companion: the repo's companion test cluster (a WALNUT_CLOUD_MODE replica with
 *            `witness-door` on), behind TLS on loopback. A and B are paired with it (bridge-local)
 *
 * The Mac shape (WorldOptions.shape 'mac'): the lead's layout seen from a switch back to the Mac. On one computer
 * (rehearsal (a)) or with B on another (rehearsal (b), `--only mac-shaped`, below).
 * B is the Mac: it keeps NO witness and nobody dials it but A's server (the copy link, which ends at A's stop); its
 * only ways out are its own links (to A's and H's daemons, used once it leads) and the companion. H is the other dev
 * box: its one Walnut service (a real host replica of A's Walnut on H's daemon, host-services.ts) keeps
 *
 *   w-h      on machine H: its service's leader door (way c for the leader: in rehearsal (a) a witness machine on H's
 *            state root, as w-b's), and through the companion's relay (`relay: w-k`), over streams H's service parks
 *            at the companion over H's own bridge. Its door url answers only for the one-time `witnesses init` (a
 *            stand-in host replica on H, as A's leader reaches the other dev box's door), then refuses every
 *            connection (endSetupLink): the Mac reaches no dev box's door, and here A cannot either (one url for both)
 *
 * and w-a has no door anybody else reaches (the dev box's door is out of the Mac's reach): the leader reaches it by
 * way a, a later leader by way c over its link to A's host service.
 *
 * The door world (WorldOptions.doorHost, rehearsal (a) only, shape 'dev'): H is a door host. Its daemon is a service
 * launcher's entry (launcher-ops.ts startLauncher), its install root and every other place of it in H's folder. A's own
 * host-server manager sets H's follower up there (hosts.machine-h.server on; WALNUT_HOST_SERVER_APP_DIR, the test knob
 * tests/helpers/replica-cluster.ts uses, stands in for an install: an app dir in H's folder that runs this tree's CLI),
 * and once H is switched to its one Walnut service (DoorHost.serve) that service holds H's runtime, runs its session
 * side and, issued its door credential by A, dials A's door for hosts (`session.host_door_urls`). B's follower is off
 * there (A's manager would now set one up on B too, where the other worlds' manager fails on the transport). Only that
 * world has any of it: every other world's H is the plain daemon above.
 *
 * Every link is a startSilentLinkProxy on THIS computer (the cuts and slowdowns are the same code in both
 * rehearsals): A to B's, A to H's, B to A's and B to H's daemon; each door (w-a, w-b, w-k: a door is one proxy, so
 * its cut is that witness out of reach for every machine); in (a), A to B's host service (way c). Each machine's
 * daemon dials the companion through w-k's proxy.
 *
 * Where B is, is its placement (BPlacement): on this computer (makeRemoteWorld, rehearsal (a)), or on another one
 * (real-world.ts, rehearsal (b)): B's processes run there through an agent, every link from B to this computer is a
 * tunnel ending at the same port there (a port of this computer picked below both ephemeral ranges: BPlacement.reversePort),
 * every link from this computer to B is a forward at a port of this computer's own pick (never B's number: run c509f8), and
 * every read of B's files runs there. A, H and the companion are always
 * here. The scenarios (remote-rehearsal.ts) reach every machine only through this interface, so (a) and (b) run the
 * same checks.
 *
 * Nothing here reads or writes outside `root` (and B's root): no ~/.open-walnut, no :3456, no real companion.
 */
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import YAML from 'yaml'
import { makeMachine, REPO, stopLeftovers, withTestKnobs, type Machine } from './world.js'
import { MACHINES_DIR, machineDaemonDir } from './socket-room.js'
import { windowEnv, writeAppDir } from '../../tests/helpers/replica-cluster.js'
import { startSilentLinkProxy, type SilentLinkProxy } from '../../tests/helpers/silent-link-proxy.js'
import { makeLoopbackCert, startTlsFront, type LoopbackCert, type TlsFront } from '../../tests/helpers/loopback-tls.js'
import { seedPrimaryPairing, startCloudBoxReplica, type CloudBoxReplica } from '../../tests/helpers/cloud-box-replica.js'
import { startWitnessMachine, type WitnessMachine } from '../../tests/helpers/witness-machines.js'
import { WITNESS_DOOR_PATH } from '../../src/core/leader/switch/witness-wire.js'
import { installGitWatch, watchEmptyTree } from './git-watch.js'
import type { StartResult } from '../../src/core/leader/switch/side.js'
import { LOCAL, type MachineIO } from './machine-io.js'
import { lineUpMachineId } from './rehearsal-machine-id.js'
import { freePort } from '../lib/free-port.mjs'
import type { SideCall } from './machine-ops.js'
import type { ServeResult } from './launcher-ops.js'
import type { FolderProcess } from '../../src/lib/home-processes.js'
import type { MacRemotePlan, ProbeResult, TunnelLog } from './isolation.js'

/** A machine's daemon: its dir and bin there, its handle in the ops that keep it, its first door port. */
export interface MachineDaemon { dir: string; bin: string; handle: string; pid: number; port: number }

/** The switch's own side of a machine (side.ts LocalSide), run on that machine. */
export interface MachineSide {
  startServer(mode: 'leader' | 'trial', timeoutMs?: number): Promise<StartResult>
  stopServer(graceMs?: number): Promise<{ wasRunning: boolean }>
  startStandby(timeoutMs?: number): Promise<StartResult>
  /** The pid of the live server on its home that may lead, or null. */
  runningPid(): Promise<number | null>
  /** The pid of the standby of its handed-over home, or null. */
  standbyPid(): Promise<number | null>
}

/**
 * The door world's H (see the top of this file). Every path is on this computer (H always is), inside H's folder.
 */
export interface DoorHost {
  /** H's install root (its WALNUT_DAEMON_STATE_DIR): its service-mode.json, its follower specs, its launcher marks. */
  installRoot: string
  /** The output of every entry the launcher started. */
  log: string
  /** H switched to its one Walnut service, as `walnut daemon update --serve` switches a host (launcher-ops.ts serveLauncher). */
  serve(timeoutMs: number): Promise<ServeResult>
  /**
   * The launcher stopped: no new start, then its entry by its recorded pid. Every entry it started, and every process
   * still running under H's folder a few seconds later (none: the launcher left nothing behind). Once; again: the same answer.
   */
  stop(): Promise<{ starts: number[]; left: FolderProcess[] }>
}

/** Shape 'mac': while this file is in H's folder, H's service runs with the experiment off (host-services.ts offFile). */
export const hostServiceOffFile = (hDir: string): string => path.join(hDir, 'service-experiment-off')

/** A machine's server started by hand (world.ts ByHand), on that machine. */
export interface ByHandRun { ok: boolean; pid?: number; log: string; logText(): Promise<string>; stop(): Promise<void> }

export interface RemoteWorld {
  root: string
  /** 'dev': two dev boxes that each keep a witness; 'mac': B keeps none and nobody dials it (see the top of this file). */
  shape: WorldShape
  /** Rehearsal (a): B on this computer; (b): B on another, `label` says which. */
  kind: 'one-box' | 'two-machines'
  label: string
  /** A also reaches w-b over its link to B's host service (way c): rehearsal (a) only. */
  wayC: boolean
  /**
   * The app B's host-server manager runs on a host in place of an install (WALNUT_HOST_SERVER_APP_DIR: this tree,
   * replica-cluster.ts writeAppDir), so B can run a follower on A once it leads (the old leader's console stands on
   * it). Shape 'dev' on one computer only; null elsewhere. H's follower is off until a check turns it on; A's row is
   * on by default, as a carried config holds the old machine, and B takes over the host service a switch leaves on A
   * (core/host-server/switch-held.ts), installing nothing.
   */
  followerApp: string | null
  a: Machine
  b: Machine
  h: Machine
  /** How to reach a machine (its files, the readers of its records, its processes). */
  io(m: Machine): MachineIO
  side(m: Machine): MachineSide
  /** One request to a machine's server; `opId` sends x-walnut-op-id; `headers` go with it (a caller's session, a browser's fetch metadata). */
  api(m: Machine, method: string, urlPath: string, body?: unknown, opId?: string, headers?: Record<string, string>): Promise<{ status: number; json: any; headers: Headers }>
  /** `walnut <args>` on machine `m` with its home, as a separate process there; its exit and output. */
  cli(m: Machine, args: string[], env?: Record<string, string>): Promise<{ code: number | null; signal: string | null; out: string }>
  /** Machine `m`'s server started by hand there; resolves once it answers /api/leader/status, or exits. */
  byHand(m: Machine, label: string, timeoutMs?: number): Promise<ByHandRun>
  daemons: Record<'a' | 'b' | 'h', MachineDaemon>
  companion: CloudBoxReplica
  /** The links, each a proxy here: `copy` is A to B's daemon (the copy link). */
  links: { copy: SilentLinkProxy; aToH: SilentLinkProxy; bToA: SilentLinkProxy; bToH: SilentLinkProxy; doorA: SilentLinkProxy; doorB: SilentLinkProxy; doorK: SilentLinkProxy; aToBService: SilentLinkProxy | null; doorH: SilentLinkProxy | null; aToHService: SilentLinkProxy | null; aToA: SilentLinkProxy | null }
  /** The door world's H (WorldOptions.doorHost), else null. */
  doorHost: DoorHost | null
  /** B as a door host too, in the world before any setup (WorldOptions.fromNothing), else null. */
  doorHostB: DoorHost | null
  /** The TLS fronts of the doors (H's in shape 'mac' only). */
  fronts: { a: TlsFront; b: TlsFront; k: TlsFront; h: TlsFront | null }
  /** The witnesses of the list, in its order. */
  witnessIds: string[]
  /** The witness roots (each machine's state dir), by witness id: paths on that witness's machine. */
  witnessRoot: Record<string, string>
  walnutId: string
  /** What the world measured of itself (rehearsal (b): the other machine's clock, the link's round trip). */
  times: Record<string, string>
  /** Why this world takes no large filler (rehearsal (b): the other machine's disk), or null. */
  noFiller?: string | null
  /** B's 127.0.0.1:`port` reaches this computer's (a service of this computer that a process on B dials: rehearsal (b)'s tunnel; nothing to do on one computer). */
  reverse(port: number): Promise<void>
  /** A port of this computer for a listener B dials through `reverse` (BPlacement.reversePort); absent: any port does (one loopback). */
  reversePort?(what: string): Promise<number>
  /** Every daemon link one machine's server dials (to the other machines' daemons, and A's to B's host service), cut or back. A door is one proxy for every machine: witnessDown. */
  cutMachine(m: 'a' | 'b', mode: 'drop-hold' | 'severed' | 'pass'): void
  /**
   * One witness out of reach by every way a machine has to it, and back: its door, its service link (way c in (a)), the
   * witness route of the daemon link to its machine (the 'link' way: the daemon link itself stays up, so the standby copy
   * goes on), and the relay through the companion (w-k's door is the relay's, so w-k down takes it; no cut here takes
   * w-h's relay alone, and w-h is refused). A door is one proxy for every machine, so it is out of reach for all of them.
   */
  witnessDown(id: 'w-a' | 'w-b' | 'w-h' | 'w-k', down: boolean): Promise<void>
  /**
   * Every way machine `m` has to the other witnesses cut, and back: its daemon link to the other dev box (the copy link, with
   * its service links), every door but its own, the witness route of every daemon link (also to H's), the companion (its relay
   * with it). The machine's own witness stays (way a). Each door is one proxy for every machine, so the other machine loses it
   * too while the cut holds.
   */
  cutAllWays(m: 'a' | 'b', down: boolean): Promise<void>
  /** The machine that keeps a witness (answers for it by way a), or null: the companion's. */
  keeps(id: string): Machine | null
  /**
   * The experiment `switchable_leader` in the config copy of the service that serves w-b over way c (its leader door,
   * replica/leader-door.ts, on B's witness root), on or off. False, and nothing changes, in a world with no way c to w-b
   * (rehearsal (b), shape 'mac').
   */
  wayCExperiment(on: boolean): boolean
  /** Start the witness machines' services once the Walnut id is known (after A's first boot): B's host replica (shape 'dev'); in shape 'mac' A's server keeps H's (host-services.ts). */
  startWitnessServices(walnutId: string): Promise<void>
  /**
   * Shape 'mac' with B on another machine only (else null): what makes B undialable, to be proven (isolation.ts), and the
   * red control of its one way to the companion. B's server port is tunnelled to nobody: `api` and `byHand` reach it
   * through the agent.
   */
  isolation: null | {
    /** What the plan allows and forbids (isolation.ts judgeTunnels). */
    plan: MacRemotePlan
    /** B's server port: nothing on this computer may listen on it, as nothing is tunnelled to it. */
    bServerPort: number
    /** Every tunnel the run asked for so far. */
    tunnels(): TunnelLog
    /** The probe on B's machine, recorded under `label` (isolation.ts probeIsolation). */
    probe(label: string): Promise<ProbeResult>
    /**
     * B's way to the companion's door and bridge cut: B's `-R` for the companion's TLS front cancelled ('tunnel'), or,
     * where the transport has no tunnel (the fake one: both machines are one loopback), the companion's door proxy
     * put out of reach for every machine ('proxy'). `restore` puts it back.
     */
    cut(): Promise<'tunnel' | 'proxy'>
    restore(): Promise<void>
  }
  /**
   * Rehearsal (b): A's link to w-b's machine for the one-time setup only (a host replica's witness has no setup
   * route on its door: in a real deployment its setup comes over the leader's daemon link to that service). Closed
   * here, after `witnesses init`: from then on A reaches w-b by its door, and once B has led over its daemon link to B's host replica. Shape 'mac': w-h's door, which
   * answers only that setup's reads; from then on nobody reaches it (A over way c, B through the relay). False when
   * the world has none.
   */
  endSetupLink(): Promise<boolean>
  stop(): Promise<void>
}

/**
 * Machine B's placement: everything that differs between B on this computer and B on another. Its places are
 * paths on B; `io` reaches B.
 */
export interface BPlacement {
  kind: RemoteWorld['kind']
  label: string
  wayC: boolean
  /** B, as a description (its folder made on B already). */
  b: Machine
  io: MachineIO
  /** PATH of B's processes after its daemon's bin. */
  basePath: string
  /** More env of B's machine (rehearsal (b): TMPDIR and the XDG places inside B's root). */
  envExtra: Record<string, string>
  /**
   * What B's walnut program pins for a caller with none of it (machine-ops.ts walnutProgram; rehearsal (b): the Mac shape's env and
   * the run's pid record). Every machine's program pins its own daemon dir.
   */
  binPin?: Record<string, string>
  /**
   * More env of A's server (rehearsal (b): WALNUT_BIND_ADDRESS=127.0.0.1). A server binds every interface by
   * default (web/bind-address.ts), and in (b) the reverse tunnel of A's door for hosts holds A's port on the dev
   * container's bridge address: A on every interface would find its own port taken there.
   */
  envExtraA: Record<string, string>
  /** B's copy of the loopback certificate, a path on B (made there now). */
  certOnB(cert: LoopbackCert): Promise<string>
  /** On B, the HOME a route's probe of host `id` runs with (daemon-routes.ts runRemoteScript). */
  routeHomeOnB(id: string): string
  /** On A, the HOME a route's probe of B runs with. */
  routeHomeOfB: string
  /** The walnut program each machine's daemon runs for the standby and the target job (`standby.walnut`). */
  walnut: string[]
  /**
   * This computer reaches B's 127.0.0.1:P: resolves to the port here that does, this computer's own pick (never P: a number B's
   * machine chose is not bound here under it, run c509f8). `here`: listen at exactly that port instead, only for a port the run
   * chose below both computers' ephemeral ranges (B's server in the one-ssh shape), which no OS hands out on either.
   */
  forward(port: number, o?: { here?: number }): Promise<number>
  /**
   * A port of this computer for a listener that B dials through a reverse tunnel, which binds the same number on B: one no OS
   * hands out on either machine (below both ephemeral ranges), free here. Absent: the OS's pick (one computer, one loopback).
   */
  reversePort?(what: string): Promise<number>
  /** A forward closed again (the setup-only link once w-b is set up). */
  unforward(port: number): Promise<void>
  reverse(port: number): Promise<void>
  /** A reverse closed again (the real tunnel red control); absent where the transport has no tunnel. */
  unreverse?(port: number): Promise<void>
  /** Throws when `port` is not one the run may use on B's machine (a Mac that dials in: the plan's range); called before a tunnel or a listener there asks for it. */
  checkPort?(port: number, what: string): void
  /** Rehearsal (b): the tunnels asked for so far and the probe on B's machine (isolation.ts); absent on one computer. */
  isolation?: {
    tunnels(): TunnelLog
    probe(label: string, o: { forbidden: number[]; bServerPort: number }): Promise<ProbeResult>
    /** Which of `ports` something on B's machine already listens on (the loopback; none over one loopback). */
    portsTaken(ports: number[]): Promise<string[]>
    /** Does B's machine connect to its own 127.0.0.1:`port` (the tunnel there is up)? */
    reaches(port: number): Promise<boolean>
  }
  /** The port B's daemon publishes now (daemon.port), as a link to it dials at each connect. */
  daemonPort(d: MachineDaemon): () => number
  /** What the placement measured (printed as TIME lines). */
  times: Record<string, string>
  /** After the world stopped its own: B's leftovers, the tunnels, B's root. */
  stop(): Promise<void>
}

/** A third machine: a folder (its HOME) and a machine id, no server. */
function hostMachine(root: string, name: string): Machine {
  const dir = path.join(root, name)
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const idFile = path.join(dir, 'machine-id')
  fs.writeFileSync(idFile, `machine-${name}\n`)
  // Where its sessions work.
  fs.mkdirSync(path.join(dir, 'work'), { recursive: true })
  return { id: `machine-${name}`, dir, idFile, home: path.join(dir, 'home'), standbyDir: path.join(dir, 'standby'), port: 0, env: { HOME: dir } }
}

/**
 * Where a machine's servers run its session daemon (experiment `in_process_daemon`): 'default' leaves
 * the setting out of the config (on by default), 'off' pins it false (the daemon program of its own).
 */
export type InProcessDaemonSetting = 'default' | 'off'

/** The setting as a run prints it on every result: "in_process_daemon=true (default)" or "in_process_daemon=false". */
export function inProcessDaemonLabel(setting: InProcessDaemonSetting): string {
  return setting === 'off' ? 'in_process_daemon=false' : 'in_process_daemon=true (default)'
}

/** The door port a machine's daemon on this computer publishes now (daemon.port): it moves when a server takes the daemon in process, or a standby takes it again. */
export function localDaemonPort(d: MachineDaemon): () => number {
  return () => {
    try {
      const port = Number(fs.readFileSync(path.join(d.dir, 'daemon.port'), 'utf8').trim())
      if (Number.isInteger(port) && port > 0) return port
    } catch { /* none published now */ }
    return d.port
  }
}

export type WorldShape = 'dev' | 'mac'

/**
 * The walnut program of the batches' receive, run with the machine id file of the machine it runs on
 * (`$HOME/machine-id`: makeMachine's, HOME is the machine's folder). The promotion keeps `standby.walnut` as it is
 * (home-path-rules.ts config-host-keyed), so after a takeover the same program runs the new leader's batches on the
 * old one: a path of one machine's file would put the other's pointer there.
 */
const receiveBesideMachineId = (walnut: string[]): string[] => ['sh', '-c', 'WALNUT_MACHINE_ID_FILE="$HOME/machine-id" exec "$@"', 'walnut-receive', ...walnut]

export interface WorldOptions {
  portA: number; portB: number; log?: (s: string) => void; inProcessDaemon?: InProcessDaemonSetting
  /** 'mac': B keeps no witness and nobody dials it (the top of this file); on another machine too (rehearsal (b), `--only mac-shaped`). Default 'dev'. */
  shape?: WorldShape
  /** Rehearsal diagnostics: log every git on a machine's home here (git-watch.ts; the machines on this computer only). */
  gitWatch?: string
  /**
   * `leader_switch.takeover` in the leader's config (the automatic takeover, remote-takeover.ts), e.g. `{ enabled: true,
   * after_s: 10, max_behind_s: 300 }`. Absent: no takeover section (the shared world: its scenarios kill a leader on purpose).
   */
  takeover?: Record<string, unknown>
  /** More env of machine A's and B's processes (a path in it is one on that machine): the rehearsal's cut file. */
  machineEnv?: (m: Machine) => Record<string, string>
  /** The door world (the top of this file): H's daemon under a service launcher, its service dialing A's door. Rehearsal (a), shape 'dev' only. */
  doorHost?: boolean
  /**
   * The door world before any setup (setup-rehearsal.ts): A's config has no `standby` and no `leader_switch` (a
   * person sets them up from Settings > Remote Hosts), A's manager runs B's follower as well as H's, no stand-in
   * keeps w-b (B's own service keeps whatever witness the setup puts there), and A restarts itself as a supervised
   * server does (machine-server.ts WALNUT_REHEARSAL_RESTART). Needs doorHost.
   */
  fromNothing?: boolean
  /**
   * B's own daemon keeps its standby watch (daemon-standby-watch.ts), as on a machine that never led: B's daemon gets
   * B's machine id file (its watch then runs as machine-b, and the daemon's gate opens) and a `walnut` on its PATH (the
   * rehearsal's program), the batches' receive there runs with the same file (receiveBesideMachineId: it keeps the
   * watch pointer beside it, where the daemon looks), and the rehearsal starts no watch of its own. On a real machine
   * neither names a file: both use the one under HOME.
   */
  watchByDaemon?: boolean
}

/** Rehearsal (a): B on this computer, a folder beside A's. */
export async function makeRemoteWorld(root: string, opts: WorldOptions): Promise<RemoteWorld> {
  fs.mkdirSync(root, { recursive: true, mode: 0o700 })
  const b = makeMachine(path.join(root, MACHINES_DIR), 'b', opts.portB)
  const place: BPlacement = {
    kind: 'one-box', label: 'this computer', wayC: true, b, io: LOCAL,
    basePath: process.env.PATH ?? '', envExtra: {}, envExtraA: {},
    certOnB: async (cert) => cert.certFile,
    routeHomeOnB: (id) => path.join(root, MACHINES_DIR, id.replace(/^machine-/, '')),
    routeHomeOfB: b.dir,
    walnut: [process.execPath, path.join(REPO, 'src', 'cli.ts')],
    forward: async (port) => port, unforward: async () => {}, reverse: async () => {},
    daemonPort: localDaemonPort,
    times: {},
    stop: async () => {},
  }
  return buildRemoteWorld(root, opts, place)
}

/**
 * A daemon the world started: its stop is in `stops` and `undo` BEFORE anything about it may throw (B's port checked against a
 * Mac plan's range), so a refused port never leaves the daemon running when the world's start fails.
 */
export function keepDaemon(port: number, stop: () => Promise<void>, lists: { stops: Array<() => Promise<void>>; undo: Array<() => Promise<unknown>> }, check?: (port: number) => void): void {
  lists.stops.push(stop)
  lists.undo.push(stop)
  check?.(port)
}

/** The world around machine B's placement: A, H, the companion, every link and the config, here. */
export async function buildRemoteWorld(root: string, opts: WorldOptions, place: BPlacement): Promise<RemoteWorld> {
  const inProcessDaemon = opts.inProcessDaemon ?? 'default'
  const mac = opts.shape === 'mac'
  // The Mac shape with B on another machine: B keeps no witness, no host replica and no door, and nothing is tunnelled to its server.
  const remoteMac = mac && place.kind !== 'one-box'
  const doorWorld = opts.doorHost === true
  if (doorWorld && (mac || place.kind !== 'one-box')) throw new Error('the door world is rehearsal (a)\'s only, in the dev shape')
  const fromNothing = opts.fromNothing === true
  if (fromNothing && !doorWorld) throw new Error('a world before any setup is the door world\'s')
  const log = opts.log ?? (() => {})
  fs.mkdirSync(root, { recursive: true, mode: 0o700 })
  const cert = makeLoopbackCert(path.join(root, 'tls'))
  // Every process started from here (the servers, the jobs, the commands) trusts the loopback certificate, nothing else changes.
  process.env.NODE_EXTRA_CA_CERTS = cert.certFile
  const certB = await place.certOnB(cert)
  const machinesDir = path.join(root, MACHINES_DIR)
  // B's manager cannot install a build here (the test transport runs only its probes, and a server from source has
  // none to send): on one computer it runs this tree instead, as the console rehearsal's does (console-world.ts).
  const followerApp = !mac && place.kind === 'one-box' ? path.join(root, 'follower-app') : null
  if (followerApp) writeAppDir(followerApp, 'source')
  const a = makeMachine(machinesDir, 'a', opts.portA)
  const b = place.b
  const h = hostMachine(machinesDir, 'h')
  const ioOf = (m: Machine): MachineIO => (m === b ? place.io : LOCAL)
  const stops: Array<() => Promise<void>> = []
  // What a start that fails half way leaves running, ended before its error goes on (the world's stop does it once built).
  const undo: Array<() => Promise<unknown>> = []
  try {
    log('companion starting')
    const companion = await startCloudBoxReplica(path.join(root, 'companion'), undefined, { env: { WALNUT_CAPABILITIES: 'bridge-door,witness-door' } })
    undo.push(() => companion.stop())
    const machines = { a, b, h }
    // Before any setup: one machine id per machine for its server and its daemon alike (rehearsal-machine-id.ts), so A
    // finds its own host row by its id, as the setup writes it for the way back (setup-plan.ts hereHostKey).
    if (fromNothing) for (const m of [a, b, h]) lineUpMachineId(m)
    const daemons = {} as RemoteWorld['daemons']
    // Before any daemon starts: the shim sits in each local machine's stub bin, first on the PATH of everything it runs.
    let stopWatch = () => {}
    if (opts.gitWatch) {
      const local = (Object.values(machines) as Machine[]).filter((m) => ioOf(m) === LOCAL)
      const { real } = installGitWatch({ log: opts.gitWatch, machines: machinesDir, binDirs: local.map((m) => path.join(m.dir, 'bin')) })
      stopWatch = watchEmptyTree({ log: opts.gitWatch, machines: machinesDir })
      log(`git watch: every git on a machine home logged to ${opts.gitWatch} (real git ${real})`)
    }
    for (const [k, m] of Object.entries(machines) as Array<['a' | 'b' | 'h', Machine]>) {
      const io = ioOf(m)
      const bin = path.join(m.dir, 'bin')
      // A walnut program named by a word (rehearsal (b)): found through each machine HOME's profile.
      const watchHere = opts.watchByDaemon === true && m === b
      const dir = machineDaemonDir(m.dir)
      // Its walnut program pins this machine's daemon dir: B's daemon runs it (the standby copy) with Walnut's own variables
      // stripped, and its CLI then looked for a daemon in the production's /tmp/open-walnut (Mac run c7a0ba).
      const pin = { WALNUT_DAEMON_DIR: dir, ...(m === b ? place.binPin ?? {} : {}) }
      await io.op('writeBin', bin, { ...(place.walnut.length === 1 && !path.isAbsolute(place.walnut[0]!) ? { profileHome: m.dir } : {}), ...(watchHere ? { walnut: true } : {}), pin })
      // The built standalone twin: the very daemon this machine's server adopts as its own (same build).
      // It dials the companion's bridge through w-k's TLS front: it trusts the loopback certificate.
      // The door world's H: the launcher's entry instead, with the host's switch on (WALNUT_HOST_RUNS_SESSIONS), as
      // tests/helpers/host-judge-cluster.ts runs its host, so its service's session side (which dials the door) is up.
      // Before any setup B is one as well (fromNothing): a host witness is read before the first lead only over a door the host dialed.
      const d = doorWorld && (m === h || (fromNothing && m === b))
        ? await io.op('startLauncher', { dir, state: path.join(m.dir, 'install'), home: m.dir, bin, log: path.join(m.dir, 'launcher-entry.log'), env: { NODE_EXTRA_CA_CERTS: cert.certFile, WALNUT_HOST_RUNS_SESSIONS: '1' } })
        : await io.op('startDaemon', { dir, home: m.dir, bin, env: { NODE_EXTRA_CA_CERTS: m === b ? certB : cert.certFile, ...(m === b ? place.envExtra : {}), ...(watchHere ? { WALNUT_MACHINE_ID_FILE: m.idFile } : {}) } })
      keepDaemon(d.port, async () => { await io.op('stopKept', d.handle).catch(() => {}) }, { stops, undo }, m === b && place.checkPort ? (port) => place.checkPort!(port, 'B\'s daemon') : undefined)
      daemons[k] = { dir, bin, handle: d.handle, pid: d.pid, port: d.port }
      log(`daemon ${m.id} on ${d.port} (${io.where})`)
      if (m === b) await place.forward(d.port)
    }
    const portOf = (k: 'a' | 'b' | 'h') => (k === 'b' ? place.daemonPort(daemons.b) : localDaemonPort(daemons[k]))
    const proxy = (port: () => number) => startSilentLinkProxy(port)
    // A link B dials through a reverse tunnel: its port is bound on B under the same number, so it is one no OS hands out there.
    const reversed = async (port: () => number, what: string) => startSilentLinkProxy(port, '127.0.0.1', place.reversePort ? { listenPort: await place.reversePort(what) } : {})
    const reversedFront = async (target: () => number, what: string) => startTlsFront(cert, target, place.reversePort ? await place.reversePort(what) : 0)
    let replicaPortB = 0
    const wmB: WitnessMachine | null = place.wayC && !mac && !fromNothing ? await startWitnessMachine({ host: 'machine-b', root: path.join(b.dir, 'leader-witness'), walnutId: null }) : null
    if (wmB) undo.push(() => wmB.close())
    // Shape 'mac': A's way c to w-h (a witness machine on H's state root, as w-b's above), and w-h's door for the setup.
    const wmH: WitnessMachine | null = mac ? await startWitnessMachine({ host: h.id, root: path.join(h.dir, 'leader-witness'), walnutId: null }) : null
    if (wmH) undo.push(() => wmH.close())
    let doorPortH = 0
    // Without way c, a setup-only link to w-b's machine (endSetupLink), the witness's record root on B.
    let setupB: { handle: string; port: number } | null = null
    let setupTarget = 0
    if (!place.wayC && !mac) {
      setupB = await place.io.op('startSetupWitness', { host: 'machine-b', root: path.join(b.dir, 'leader-witness') }) as { handle: string; port: number }
      const h = setupB.handle
      undo.push(async () => { await place.io.op('stopKept', h).catch(() => {}) })
      // The link dials the forward's own port here, not w-b's number on B.
      setupTarget = await place.forward(setupB.port)
    }
    // A link to a machine's daemon dials the port that daemon publishes now, as a leader's tunnel does
    // (it reads daemon.port on the host at each connect): with the daemon in a server's process the port
    // moves each time a process takes the runtime (the server's boot, the standby after a switch).
    const links: RemoteWorld['links'] = {
      copy: await proxy(portOf('b')), aToH: await proxy(portOf('h')),
      bToA: await reversed(portOf('a'), 'the link to A\'s daemon'), bToH: await reversed(portOf('h'), 'the link to H\'s daemon'),
      doorA: await proxy(() => a.port), doorB: await proxy(() => replicaPortB), doorK: await reversed(() => companion.port, 'the companion\'s plain door'),
      aToBService: wmB ? await proxy(() => wmB.port) : setupB ? await proxy(() => setupTarget) : null,
      // Before any setup: A's own host row reaches A's own daemon, as a computer listed in its own Remote Hosts.
      aToA: fromNothing ? await proxy(portOf('a')) : null,
      doorH: mac ? await proxy(() => doorPortH) : null, aToHService: wmH ? await proxy(() => wmH.port) : null,
    }
    undo.push(() => Promise.all(Object.values(links).map((p) => p?.close())))
    // B dials w-k's front in every shape, and w-a's and w-b's in the one-ssh shape (the Mac dials neither).
    const fronts = {
      a: remoteMac ? await startTlsFront(cert, () => links.doorA.port) : await reversedFront(() => links.doorA.port, 'w-a\'s TLS front'),
      b: remoteMac ? await startTlsFront(cert, () => links.doorB.port) : await reversedFront(() => links.doorB.port, 'w-b\'s TLS front'),
      k: await reversedFront(() => links.doorK.port, 'w-k\'s TLS front'),
      h: links.doorH ? await startTlsFront(cert, () => links.doorH!.port) : null,
    }
    undo.push(() => Promise.all(Object.values(fronts).map((f) => f?.close())))
    // What B dials on this computer, at the same port on B: its links to A's and H's daemons, every door (B is a
    // client of all three witnesses), the companion's git, and A's door for hosts. What this computer dials on B:
    // B's door for hosts (and its API), its daemon (above, followed as it moves) and its host service (startServiceB).
    // The Mac with B on another machine dials out to what a Mac reaches and nothing else (isolation.ts): the companion's
    // door and bridge, its git, the daemons of A and H (once it leads), and A's door for hosts (the switch back to A names it).
    // Never a witness door of a dev box (w-a's, w-h's: the Mac reaches none), and no tunnel to B's server (its API goes through the agent).
    const macPlan: MacRemotePlan | null = !remoteMac ? null : {
      reverse: [
        { port: fronts.k.port, what: 'the companion\'s TLS front (w-k\'s door, the bridge)' }, { port: links.doorK.port, what: 'the companion\'s plain door (its git)' },
        { port: links.bToA.port, what: 'the link to A\'s daemon' }, { port: links.bToH.port, what: 'the link to H\'s daemon' }, { port: a.port, what: 'A\'s door for hosts' },
      ],
      forbidden: [
        { port: fronts.a.port, what: 'w-a\'s TLS front' }, { port: links.doorA.port, what: 'w-a\'s door' },
        { port: fronts.h!.port, what: 'w-h\'s TLS front' }, { port: links.doorH!.port, what: 'w-h\'s door' },
        { port: fronts.b.port, what: 'w-b\'s TLS front' }, { port: links.doorB.port, what: 'w-b\'s door' },
        { port: b.port, what: 'B\'s server' },
      ],
    }
    if (macPlan) { place.checkPort?.(b.port, 'B\'s server'); for (const r of macPlan.reverse) place.checkPort?.(r.port, r.what) }
    // Ports made up on this computer are dialed (or must be silent) on B's machine too: an unrelated listener there holding one would be asked for a TLS handshake.
    if (macPlan && place.isolation) {
      const taken = await place.isolation.portsTaken([...macPlan.forbidden, ...macPlan.reverse].map((p) => p.port))
      if (taken.length) throw new Error(`a port the run uses answers on B's machine already (${taken.join(', ')}): another service holds it; nothing was started that depends on it, run again`)
    }
    for (const p of macPlan ? macPlan.reverse.map((r) => r.port) : [links.bToA.port, links.bToH.port, links.doorK.port, fronts.a.port, fronts.b.port, fronts.k.port, a.port]) await place.reverse(p)
    // B's server in the one-ssh shape: a port the run chose below both ephemeral ranges (--port-base), so the same number here is safe.
    if (!remoteMac) await place.forward(b.port, { here: b.port })
    const door = (f: TlsFront) => `https://127.0.0.1:${f.port}${WITNESS_DOOR_PATH}`
    const keyOf = (m: Machine): 'a' | 'b' | 'h' => (m === a ? 'a' : m === b ? 'b' : 'h')
    // A route's probe (the host server manager's free ports) runs where the server runs, with a stand-in HOME there.
    const routeFromA = (m: Machine, p: SilentLinkProxy) => ({ port: p.port, home: m === b ? place.routeHomeOfB : m.dir, path: `${daemons[keyOf(m)].bin}${path.delimiter}${process.env.PATH ?? ''}` })
    // On one computer the probe takes that host's own bin (as before (b)); on B, B's, the only one there.
    const routeFromB = (m: Machine, p: SilentLinkProxy) => ({ port: p.port, home: place.routeHomeOnB(m.id), path: `${place.kind === 'one-box' ? daemons[keyOf(m)].bin : daemons.b.bin}${path.delimiter}${place.basePath}` })
    const routeCutFile = (m: Machine) => path.join(m.dir, 'witness-route-cut')
    const machineEnv = (m: Machine, k: 'a' | 'b', routes: Record<string, { port: number; home: string; path: string }>, extra: Record<string, string> = {}): Record<string, string> => ({
      ...m.env,
      PATH: `${daemons[k].bin}${path.delimiter}${k === 'b' ? place.basePath : process.env.PATH ?? ''}`,
      WALNUT_DAEMON_DIR: daemons[k].dir, WALNUT_STREAMS_DIR: path.join(daemons[k].dir, 'streams'), WALNUT_SPAWN_JOURNAL: path.join(daemons[k].dir, 'spawn-journal.jsonl'),
      WALNUT_LEGACY_STREAMS_DIR: path.join(daemons[k].dir, 'no-legacy'), WALNUT_HOST_SERVER_ROOT: path.join(m.dir, 'host-root'),
      WALNUT_CAPABILITIES: 'witness-door', WALNUT_LEADER_SWITCH_TEST_KNOBS: '1', NODE_EXTRA_CA_CERTS: k === 'b' ? certB : cert.certFile,
      WALNUT_DISABLE_SEARCH: '1', WALNUT_DISABLE_BACKGROUND_AI: '1', WALNUT_LOCAL_CLAUDE_PROBE: '0', WALNUT_NO_AUTO_UPDATE: '1',
      WALNUT_REHEARSAL_DAEMON_ROUTES: JSON.stringify(routes),
      // A witness route cut (witnessDown, cutAllWays): the hosts whose witness this server must not reach over its daemon link.
      WALNUT_REHEARSAL_WITNESS_ROUTE_CUT: routeCutFile(m),
      // The config decides (below), never an inherited per-process override.
      WALNUT_IN_PROCESS_DAEMON: '',
      // In process, the runtime keeps its sessions at a stop as the production dir's does (a deploy, a switch
      // stop), and the next process adopts them; an isolated dir's would be ended with it (daemon-standalone.ts
      // shouldReapOnExit). A daemon program of its own outlives every server either way.
      ...(inProcessDaemon === 'off' ? {} : { WALNUT_DAEMON_PERSISTENT: '1' }),
      ...(k === 'b' ? place.envExtra : place.envExtraA),
      ...windowEnv(), ...extra, ...(opts.machineEnv?.(m) ?? {}),
    })
    // Each machine's server runs from its own checkout (B's: the code staged on B).
    const server = async (x: Machine) => { const r = await ioOf(x).op('runtime'); return [r.bun, path.join(r.repo, 'scripts/leader-switch/machine-server.ts'), '--port', String(x.port), '--dev'] }
    a.start = await server(a)
    b.start = await server(b)
    // Shape 'mac': H's one service, as the host-server manager would run it there (host-services.ts), with its witness.
    const hostServices: Record<string, string> = mac ? { WALNUT_REHEARSAL_HOST_SERVICES: JSON.stringify({ [h.id]: { port: await freePort(), dir: h.dir, offFile: hostServiceOffFile(h.dir), env: { HOME: h.dir, WALNUT_MACHINE_ID_FILE: h.idFile, WALNUT_CAPABILITIES: 'witness-door', NODE_EXTRA_CA_CERTS: cert.certFile } } }) } : {}
    // The door world: A's manager installs from an app dir in H's folder, into a host root under each host's HOME (the
    // same place as the other worlds' for A's own, a.dir/host-root, and H's in H's folder), and offers H the one service.
    let doorA: Record<string, string> = {}
    if (doorWorld) {
      writeAppDir(path.join(h.dir, 'app'), 'source')
      doorA = { WALNUT_HOST_SERVER_APP_DIR: path.join(h.dir, 'app'), WALNUT_HOST_SERVER_ROOT: '$HOME/host-root', WALNUT_SERVICE_LAUNCHER: '1', WALNUT_HOST_SERVICE_OFFER: '1', ...(fromNothing ? { WALNUT_REHEARSAL_RESTART: '1' } : {}) }
    }
    const witnessLinks = { ...(links.aToBService ? { [b.id]: links.aToBService.port } : {}), ...(links.aToHService ? { [h.id]: links.aToHService.port } : {}) }
    a.env = machineEnv(a, 'a', { [b.id]: routeFromA(b, links.copy), [h.id]: routeFromA(h, links.aToH), ...(links.aToA ? { [a.id]: routeFromA(a, links.aToA) } : {}) }, { ...(Object.keys(witnessLinks).length ? { WALNUT_REHEARSAL_WITNESS_LINKS: JSON.stringify(witnessLinks) } : {}), ...hostServices, ...doorA })
    // B on another machine gets no host-services seam: it names H's folder and a program of this computer, which B's daemon could not run, and a Mac keeps no host's service.
    b.env = machineEnv(b, 'b', { [a.id]: routeFromB(a, links.bToA), [h.id]: routeFromB(h, links.bToH) }, { ...(remoteMac ? {} : hostServices), ...(followerApp ? { WALNUT_HOST_SERVER_APP_DIR: followerApp } : {}) })
    // Its door for hosts (the leader's /host-door, ws:// to loopback), which the handover's door steps (a credential for it, telling the hosts) are about.
    // A Mac behind a NAT names no door for hosts to dial: B on another machine names none, and the handover leaves A's host service all the same.
    const m = (x: Machine) => ({ id: x.id, home: x.home, standby_dir: x.standbyDir, port: x.port, start_command: x.start, env: x.env, host_key: x.id, ...(remoteMac && x === b ? {} : { doors: [`ws://127.0.0.1:${x.port}/host-door`] }) })
    // Where a session on a leader's own daemon works (it becomes a session of the old machine as a host after a switch).
    fs.mkdirSync(path.join(a.dir, 'work'), { recursive: true })
    await place.io.op('mkdir', path.join(b.dir, 'work'))
    const cfg = {
      // The default leaves in_process_daemon out (on by default); 'off' pins the daemon program of its own.
      experimental: { switchable_leader: true, ...(inProcessDaemon === 'off' ? { in_process_daemon: false } : {}) },
      // Shape 'mac': H's follower is the person's choice (not the default), so the manager, which cannot install it here,
      // never takes down the one host-services.ts keeps. The door world: H's on, B's off (the top of this file).
      // Shape 'dev': H has no follower by default (B could start one now, followerApp): a check that wants one turns it
      // on. A's row has no server switch, as a real config holds the old machine: on by default, so the host service a
      // switch leaves on A stays up under B (its own leader skips it: the row is that machine, by its machine id).
      hosts: { [a.id]: { hostname: a.id }, [b.id]: { hostname: b.id, ...(doorWorld ? { server: { enabled: fromNothing } } : {}) }, [h.id]: { hostname: h.id, ...(mac || doorWorld ? { server: { enabled: true } } : followerApp ? { server: { enabled: false } } : {}) } },
      // The door world: A's door for hosts, which H's service dials once A issued it its door credential (leader-issue.ts).
      ...(doorWorld ? { session: { host_door_urls: [`ws://127.0.0.1:${a.port}/host-door`] } } : {}),
      cloud_bridge: { url: `wss://127.0.0.1:${fronts.k.port}/bridge` },
    }
    // Before any setup there is no standby and no switch (fromNothing).
    const sections = fromNothing ? {} : {
      // The copy goes to B over A's link to B's daemon (the copy link kind daemon); B's program runs `standby receive` there.
      standby: { dir: b.standbyDir, host: b.id, walnut: opts.watchByDaemon ? receiveBesideMachineId(place.walnut) : place.walnut, interval_seconds: 5 },
      leader_switch: {
        witnesses: mac ? [
          { id: 'w-a', machine: a.id, host: a.id },
          { id: 'w-h', machine: h.id, host: h.id, url: door(fronts.h!), relay: 'w-k' },
          { id: 'w-k', url: door(fronts.k) },
        ] : [
          { id: 'w-a', machine: a.id, url: door(fronts.a) },
          { id: 'w-b', machine: b.id, host: b.id, url: door(fronts.b) },
          { id: 'w-k', url: door(fronts.k) },
        ],
        machines: [m(a), m(b)],
        back_window_hours: 24,
        ...(opts.takeover ? { takeover: opts.takeover } : {}),
      },
    }
    fs.mkdirSync(a.home, { recursive: true, mode: 0o700 })
    fs.writeFileSync(path.join(a.home, 'config.yaml'), YAML.stringify({ ...cfg, ...sections }))
    // The data remote goes to the companion through its link too (doorK, plain http as the companion serves git):
    // a cut of the companion cuts its git sync as well, as on a real machine.
    await seedPrimaryPairing(a.home, `127.0.0.1:${links.doorK.port}`, companion.tokens)
    const serviceB: { handle: string | null } = { handle: null }
    const setupH: { handle: string | null } = { handle: null }
    const all = Object.values(links).filter((p): p is SilentLinkProxy => !!p)
    // Read at each cut: the setup-only link leaves once it is closed (endSetupLink), so no cut or mend touches it.
    const ofMachine = { a: () => [links.copy, links.aToH, ...(links.aToBService ? [links.aToBService] : []), ...(links.aToHService ? [links.aToHService] : [])], b: () => [links.bToA, links.bToH] }
    const side = (x: Machine): MachineSide => {
      const call = (c: SideCall) => ioOf(x).op('side', x, c)
      return {
        startServer: (mode, ms) => call({ method: 'startServer', args: [mode, ms] }) as Promise<StartResult>,
        stopServer: (ms) => call({ method: 'stopServer', args: [ms] }) as Promise<{ wasRunning: boolean }>,
        startStandby: (ms) => call({ method: 'startStandby', args: [ms] }) as Promise<StartResult>,
        runningPid: async () => ((await call({ method: 'runningServer' })) as { pid: number } | null)?.pid ?? null,
        standbyPid: async () => ((await call({ method: 'standbyServer' })) as { pid: number } | null)?.pid ?? null,
      }
    }
    const api: RemoteWorld['api'] = async (x, method, urlPath, body, opId, extra) => {
      // B's server is tunnelled to nobody (remoteMac): its API is reached from B's own loopback, through the agent.
      if (remoteMac && x === b) {
        const r = await place.io.op('http', { port: x.port, method, path: urlPath, headers: { 'content-type': 'application/json', ...(opId ? { 'x-walnut-op-id': opId } : {}), ...extra }, ...(body === undefined ? {} : { body: JSON.stringify(body) }), timeoutMs: 20_000 })
        return { status: r.status, json: (() => { try { return JSON.parse(r.body) } catch { return null } })(), headers: new Headers(r.headers) }
      }
      const res = await fetch(`http://127.0.0.1:${x.port}${urlPath}`, {
        method,
        headers: { 'content-type': 'application/json', ...(opId ? { 'x-walnut-op-id': opId } : {}), ...extra },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(20_000),
      })
      return { status: res.status, json: await res.json().catch(() => null), headers: res.headers }
    }
    const doorOf = (m: Machine, k: 'b' | 'h'): DoorHost => {
      let stopped: ReturnType<DoorHost['stop']> | null = null
      return {
        installRoot: path.join(m.dir, 'install'),
        log: path.join(m.dir, 'launcher-entry.log'),
        async serve(timeoutMs) {
          const r = await LOCAL.op('serveLauncher', daemons[k].handle, { walnutId: world.walnutId, timeoutMs })
          if (r.ok && r.pid) Object.assign(daemons[k], { pid: r.pid, port: localDaemonPort(daemons[k])() })
          return r
        },
        stop: () => (stopped ??= (async () => {
          const { starts } = await LOCAL.op('launcherEntries', daemons[k].handle)
          await LOCAL.op('stopKept', daemons[k].handle)
          // What an entry started ends with it (the follower the daemon ran until the service took over, a command's
          // job): a few seconds for it to go before what is left counts.
          let left = await LOCAL.op('processesIn', [m.dir])
          for (let i = 0; i < 40 && left.length; i++) { await new Promise((r) => setTimeout(r, 250)); left = await LOCAL.op('processesIn', [m.dir]) }
          return { starts, left }
        })()),
      }
    }
    // The hosts whose witness route is cut now, kept in a file on each dev box (WALNUT_REHEARSAL_WITNESS_ROUTE_CUT): changes go one at a time.
    const routeCut = new Set<string>()
    let routeQueue: Promise<unknown> = Promise.resolve()
    const setRouteCut = (hosts: string[], down: boolean): Promise<void> => {
      const next = routeQueue.catch(() => {}).then(async () => {
        for (const host of hosts) { if (down) routeCut.add(host); else routeCut.delete(host) }
        await Promise.all([a, b].map((m) => (routeCut.size ? ioOf(m).op('write', routeCutFile(m), JSON.stringify([...routeCut])) : ioOf(m).op('rm', routeCutFile(m)))))
      })
      routeQueue = next
      return next
    }
    const doorHost: DoorHost | null = doorWorld ? doorOf(h, 'h') : null
    const doorHostB: DoorHost | null = fromNothing ? doorOf(b, 'b') : null
    const world: RemoteWorld = {
      root, shape: mac ? 'mac' : 'dev', kind: place.kind, label: place.label, wayC: place.wayC, followerApp, a, b, h, daemons, companion, links, fronts, doorHost, doorHostB,
      witnessIds: mac ? ['w-a', 'w-h', 'w-k'] : ['w-a', 'w-b', 'w-k'],
      witnessRoot: {
        'w-a': path.join(a.dir, 'leader-witness'), [mac ? 'w-h' : 'w-b']: path.join(mac ? h.dir : b.dir, 'leader-witness'),
        'w-k': path.join(companion.box.home, '.local', 'state', 'open-walnut', 'leader-witness'),
      },
      walnutId: '',
      times: place.times,
      io: ioOf,
      side,
      api,
      cli: (x, args, env = {}) => ioOf(x).op('cli', x.home, args, withTestKnobs(env)),
      async byHand(x, label, timeoutMs = 120_000) {
        const io = ioOf(x)
        const r = await io.op('byHandStart', x, label)
        const logText = async () => (await io.op('text', r.log)) ?? ''
        const stop = async () => { await io.op('stopPid', r.pid, 30_000).catch(() => {}) }
        const deadline = Date.now() + timeoutMs
        while (Date.now() < deadline && await io.op('alive', r.pid)) {
          const ok = await (remoteMac && x === b ? io.op('http', { port: x.port, method: 'GET', path: '/api/leader/status', timeoutMs: 5_000 }) : fetch(`http://127.0.0.1:${x.port}/api/leader/status`, { signal: AbortSignal.timeout(5_000) })).catch(() => null)
          if (ok) return { ok: true, pid: r.pid, log: r.log, logText, stop }
          await new Promise((res) => setTimeout(res, 250))
        }
        await stop()
        return { ok: false, log: r.log, logText, stop }
      },
      reverse: (port) => place.reverse(port),
      ...(place.reversePort ? { reversePort: (what: string) => place.reversePort!(what) } : {}),
      cutMachine(k, mode) { for (const p of ofMachine[k]()) p.setMode(mode) },
      wayCExperiment(on) {
        if (!wmB) return false
        wmB.enabled = on
        return true
      },
      keeps: (id) => (id === 'w-a' ? a : id === 'w-b' && !mac ? b : id === 'w-h' && mac ? h : null),
      async witnessDown(id, down) {
        const mode = down ? 'drop-hold' : 'pass'
        if (id === 'w-h') throw new Error('witnessDown(w-h): its relay rides w-k\'s door, which no cut takes without w-k; take w-k down instead')
        if (id === 'w-a') links.doorA.setMode(mode)
        if (id === 'w-b') { links.doorB.setMode(mode); links.aToBService?.setMode(mode) }
        if (id === 'w-k') links.doorK.setMode(mode)
        const keeper = world.keeps(id)
        if (keeper) await setRouteCut([keeper.id], down)
      },
      async cutAllWays(k, down) {
        const mode = down ? 'drop-hold' : 'pass'
        // The link to the other dev box (A's: the copy link, with its service links; B's: its link to A) and every door but its own. Not the links to H (no witness there in the dev shape; H's witness route is cut below).
        const ways = k === 'a' ? [links.copy, links.aToBService, links.aToHService, links.doorB, links.doorH, links.doorK] : [links.bToA, links.doorA, links.doorH, links.doorK]
        for (const p of ways) p?.setMode(mode)
        await setRouteCut([a.id, b.id, h.id], down)
      },
      isolation: macPlan && place.isolation ? (() => {
        const iso = place.isolation!
        let cutKind: 'tunnel' | 'proxy' | null = null
        return {
          plan: macPlan, bServerPort: b.port,
          tunnels: () => iso.tunnels(),
          // B's own server listens on B's loopback: only the doors a Mac cannot reach must be silent there.
          probe: (label: string) => iso.probe(label, { forbidden: macPlan.forbidden.filter((f) => f.port !== b.port).map((f) => f.port), bServerPort: b.port }),
          async cut() {
            // B's way to the companion's door and bridge (one port, the companion's TLS front): its -R, or, with no tunnel, the companion's proxy.
            // Recorded only once it is cut: a cancel that failed leaves the tunnel as it was, and there is nothing to restore.
            if (place.unreverse) { await place.unreverse(fronts.k.port); cutKind = 'tunnel' } else { await world.witnessDown('w-k', true); cutKind = 'proxy' }
            return cutKind
          },
          async restore() {
            const kind = cutKind
            cutKind = null
            if (kind === 'tunnel') await place.reverse(fronts.k.port)
            else if (kind === 'proxy') await world.witnessDown('w-k', false)
            // B's way is up again when its own machine connects to the port (not H's streams: B is no part of that path).
            if (kind) {
              const until = Date.now() + 30_000
              while (!(await iso.reaches(fronts.k.port).catch(() => false))) {
                if (Date.now() > until) throw new Error(`B's machine does not connect to its 127.0.0.1:${fronts.k.port} within 30 s of the cut being put back`)
                await new Promise((r) => setTimeout(r, 500))
              }
            }
          },
        }
      })() : null,
      async startWitnessServices(walnutId) {
        world.walnutId = walnutId
        if (mac) {
          wmH!.walnutId = walnutId
          // w-h's door for the setup's reads only (endSetupLink closes it): a host replica on H's state root, as B's below.
          const r = await LOCAL.op('startService', { base: path.join(h.dir, 'setup-service'), machineDir: h.dir, machineId: h.id, walnutId, witness: 'w-h' })
          setupH.handle = r.handle
          doorPortH = r.port
          return
        }
        if (wmB) wmB.walnutId = walnutId
        if (setupB) await place.io.op('setSetupWitnessWalnut', setupB.handle, walnutId)
        const r = await place.io.op('startService', { base: path.join(b.dir, 'service'), machineDir: b.dir, machineId: b.id, walnutId, witness: 'w-b' })
        // w-b's door is reached here at the forward's own port, not the replica's number on B.
        const here = await place.forward(r.port)
        serviceB.handle = r.handle
        replicaPortB = here
      },
      async endSetupLink() {
        if (mac) {
          if (!setupH.handle) return false
          const handle = setupH.handle
          setupH.handle = null
          // The proxy stays and dials a listener that closes every connection at once: a reach to w-h's door fails at once.
          const refuser = net.createServer((sock) => sock.destroy())
          await new Promise<void>((r) => refuser.listen(0, '127.0.0.1', () => r()))
          stops.push(() => new Promise<void>((r) => refuser.close(() => r())))
          doorPortH = (refuser.address() as net.AddressInfo).port
          await LOCAL.op('stopKept', handle)
          return true
        }
        if (!setupB) return false
        const { handle, port } = setupB
        setupB = null
        // The proxy stays (closed with the world), so its port is never another's, and now dials a listener of this
        // process that closes every connection at once: A's reach to it fails at once and A's next way is tried. The
        // scenarios no longer see it (no cut or mend touches it). Then the tunnel to B and the door there go.
        const refuser = net.createServer((sock) => sock.destroy())
        await new Promise<void>((r) => refuser.listen(0, '127.0.0.1', () => r()))
        stops.push(() => new Promise<void>((r) => refuser.close(() => r())))
        setupTarget = (refuser.address() as net.AddressInfo).port
        links.aToBService = null
        await place.unforward(port)
        await place.io.op('stopKept', handle)
        return true
      },
      async stop() {
        stopWatch()
        await world.endSetupLink().catch(() => false)
        for (const x of [a, b]) await side(x).stopServer(10_000).catch(() => {})
        if (serviceB.handle) await place.io.op('stopKept', serviceB.handle).catch(() => {})
        await wmB?.close().catch(() => {})
        await wmH?.close().catch(() => {})
        await Promise.all(Object.values(fronts).map((f) => f?.close().catch(() => {})))
        await Promise.all(all.map((p) => p.close().catch(() => {})))
        await doorHost?.stop().catch(() => {})
        await doorHostB?.stop().catch(() => {})
        for (const s of stops) await s()
        await companion.stop().catch(() => {})
        // What the daemons started outlives them (a host service the handover configured, a CLI): every process left whose HOME is a machine here.
        await stopLeftovers(machinesDir)
        await place.stop()
      },
    }
    return world
  } catch (err) {
    for (const u of undo.reverse()) await u().catch(() => {})
    await stopLeftovers(machinesDir).catch(() => {})
    await place.stop().catch(() => {})
    throw err
  }
}
