/**
 * Every way DaemonConnection reaches a host's daemon, and how that daemon gets
 * this server's build after a deploy. A kind with no update path silently keeps an
 * old daemon forever: 2026-11-03, a Mac that joined over the host network kept a
 * daemon 8 hours older than the server, because every update path ran over SSH and
 * that kind has none, while a comment said it "updates itself" (nothing did).
 *
 * DaemonConnection decides its transport only through `daemonLinkKind`, and each
 * kind here names its update path (the file and the symbol that do it) or an
 * exemption with its reason. tests/providers/daemon-update-paths-ratchet.test.ts
 * fails when a kind (or a new `SshTarget.via`) has neither.
 *
 * Each kind with a path also says how its automatic replacements are batched: it waits out
 * the update gap (at most one automatic replacement every 2 hours, daemon-update-gap.ts) and
 * has a request path that updates it now (host_daemon_update), or it names why not.
 */
import type { SshTarget } from './session-io.js'
import { doorOnlySentence } from '../core/hosts/host-transports.js'
import { thisMachine } from '../core/own-machine.js'

export const DAEMON_LINK_KINDS = ['local', 'ssh', 'net', 'cloud-tunnel', 'direct-url', 'door'] as const
export type DaemonLinkKind = typeof DAEMON_LINK_KINDS[number]

export interface DaemonLinkFacts {
  hostKey: string
  via?: SshTarget['via']
  /** The connection was dialled straight to a daemon URL (connectDirect). */
  dialledDirect: boolean
}

/** The one classifier: which kind of link this is. */
export function daemonLinkKind(c: DaemonLinkFacts, cloudBoxAlias: string): DaemonLinkKind {
  if (c.hostKey === '__local__') return 'local'
  if (c.hostKey === cloudBoxAlias) return 'cloud-tunnel'
  switch (c.via) {
    case undefined: break
    case 'net': return 'net'
    // Never a connection: the pool refuses a door target before any dial (core/hosts/host-transports.ts).
    case 'door': return 'door'
    default: {
      // A new `via` fails to compile here until it is named (and so given a row below).
      // At run time an unknown value keeps the old reading (ssh), as before this table.
      const unknown: never = c.via
      void unknown
    }
  }
  return c.dialledDirect ? 'direct-url' : 'ssh'
}

type CodeRef = { file: string; symbol: string }

/** How a path's automatic replacements are batched: the gap and the request path, or why it has neither. */
export type DaemonUpdateBatch =
  | { gap: CodeRef[]; request: CodeRef[] }
  | { unbatched: string }

export type DaemonUpdatePath =
  | { path: string; code: CodeRef[]; batch: DaemonUpdateBatch }
  | { exempt: string; code?: CodeRef[] }

export const DAEMON_UPDATE_PATHS: Record<DaemonLinkKind, DaemonUpdatePath> = {
  local: {
    path: 'LocalDaemon.ensureRunning compares the running Walnut server with this build and replaces it: a managed one through `walnut daemon update`, '
      + 'run detached with the tail after it; an unmanaged one only after the new build served in a trial run, the old one kept to go back to',
    code: [
      { file: 'src/providers/local-daemon.ts', symbol: 'updateManagedDaemon' },
      { file: 'src/providers/local-daemon-service.ts', symbol: 'updateLocalService' },
      { file: 'src/providers/local-daemon.ts', symbol: 'refuseReplacement' },
    ],
    batch: {
      unbatched: 'this machine\'s own process manager is replaced when Walnut itself starts on a new build, together with the server it runs in: '
        + 'one restart of Walnut is one replacement, so there is nothing to batch, and restarting Walnut is the way to have it now',
    },
  },
  ssh: {
    path: 'every connect reads `daemon.version` over SSH and service-updates a Walnut server of another build (detached on the host), '
      + 'or stages the new build, tries it in a throwaway dir, and only then stops the old one, whose files are kept to go back to (rechecked while postponed)',
    code: [
      { file: 'src/providers/daemon-connection.ts', symbol: 'shouldUpgradeDaemon' },
      { file: 'src/providers/daemon-connection.ts', symbol: 'updateManagedDaemon' },
      { file: 'src/providers/daemon-connection.ts', symbol: 'trialStaged' },
    ],
    batch: {
      gap: [
        { file: 'src/providers/daemon-connection.ts', symbol: 'shouldUpgradeDaemon' },
        { file: 'src/providers/daemon-connection.ts', symbol: 'hostUpdateGap' },
      ],
      request: [
        { file: 'src/providers/daemon-connection.ts', symbol: 'requestDaemonUpdate' },
        { file: 'src/providers/daemon-update-request.ts', symbol: 'RequestedUpdate' },
      ],
    },
  },
  net: {
    path: 'a connect to a Walnut server of another build uploads this build over that link itself (fs.writePart, exec.run) and runs `walnut daemon update` there, detached; '
      + 'on a Mac whose launchd starts no jobs now (a dark wake) the update is deferred before anything stops, and asked again after the cooldown',
    code: [
      { file: 'src/providers/daemon-service-launchd.ts', symbol: 'launchdSpawnsJobs' },
      { file: 'src/providers/daemon-net-update.ts', symbol: 'NetDaemonUpdater' },
      { file: 'src/providers/daemon-net-update-io.ts', symbol: 'createNetUpdateIo' },
      { file: 'src/providers/daemon-connection.ts', symbol: 'NetDaemonUpdater' },
    ],
    batch: {
      gap: [
        { file: 'src/providers/daemon-net-update-decide.ts', symbol: 'decideNetUpdate' },
        { file: 'src/providers/daemon-net-update.ts', symbol: 'hostUpdateGap' },
      ],
      request: [
        { file: 'src/providers/daemon-connection.ts', symbol: 'requestDaemonUpdate' },
        { file: 'src/providers/daemon-net-update.ts', symbol: 'request' },
      ],
    },
  },
  'cloud-tunnel': {
    exempt: 'the cloud companion starts this Walnut server from its own build and replaces it on every new companion build '
      + '(LocalDaemon version check in `cloud-tunnel-daemon.ts`); this Mac runs a different build, and replacing it from here would fight the companion',
    code: [{ file: 'src/providers/cloud-tunnel-daemon.ts', symbol: 'LocalDaemon' }],
  },
  'direct-url': {
    exempt: 'only tests dial a remote Walnut server straight by its URL (a MockDaemon or a twin they started); nothing deploys it, and the test owns its build',
  },
  door: {
    exempt: 'a door row is never dialled (the pool refuses its target before anything is dialled), so this Walnut holds no link to the Walnut server there and replaces nothing: '
      + 'the machine\'s own Walnut replaces that Walnut server as its local one when it starts on a new build',
    code: [
      { file: 'src/providers/daemon-connection.ts', symbol: 'DoorOnlyHostError' },
      { file: 'src/providers/local-daemon.ts', symbol: 'updateManagedDaemon' },
    ],
  },
}

/** WALNUT_NET_DAEMON_UPDATE=0 (or false/off/no): the automatic update of host network daemons is off. */
export function netDaemonUpdateTurnedOff(env: Record<string, string | undefined> = process.env): boolean {
  return ['0', 'false', 'off', 'no'].includes((env.WALNUT_NET_DAEMON_UPDATE ?? '').trim().toLowerCase())
}

/**
 * How the daemon on `name` (reached as `kind`) gets a newer build, in one sentence the user
 * can act on (no final period). The ONE wording every surface says after "needs an update":
 * DaemonConnection's refusals, the host status frame (`daemonUpdateHow`, shown by the web
 * console's fix line) and host_daemon_update's answer. A host network machine whose config
 * says `autofix: false` is updated only on request (daemon-net-update.ts), hence "unless".
 */
export function daemonUpdateHowSentence(
  kind: DaemonLinkKind, name: string,
  /** `host`: the host's alias, for the op that updates it now (host_daemon_update takes the alias, not the label). */
  opts: { env?: Record<string, string | undefined>; host?: string } = {},
): string {
  switch (kind) {
    case 'local': return 'Walnut updates itself on this machine when it starts: restart Walnut to update it'
    case 'cloud-tunnel': return 'Deploying the cloud companion updates Walnut there (the companion starts it from its own build)'
    case 'net': {
      const ask = `use "Update Walnut there" in Settings › Hosts`
      if (netDaemonUpdateTurnedOff(opts.env)) return `The automatic Walnut update for host network machines is turned off on ${thisMachine()} (WALNUT_NET_DAEMON_UPDATE=0): ${ask}`
      return `Walnut updates its server on ${name} by itself after a deploy (unless its automatic fixes are off), or ${ask} to do it now`
    }
    case 'direct-url': return 'This is a test host reached by its URL: the test that started it owns its build'
    case 'door': return doorOnlySentence(name, `Walnut on ${name} updates itself there`)
    case 'ssh': return `Walnut updates its server on ${name} by itself over SSH (at most once every 2 hours; a feature that needs the newer one starts it sooner), or host_daemon_update ${opts.host ?? name} does it now`
  }
}
