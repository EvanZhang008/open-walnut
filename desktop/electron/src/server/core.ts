/**
 * The questions about this Mac that Walnut's own Swift files answer: which Walnut is installed and
 * how it is started, whose a running server is, install.sh, the `walnut` command, the app's update.
 * They go to the app's own program in its `--app-core` mode (native/launcher/AppCore.swift, which
 * says what each answer means), kept running while the app does. A server that is not this app's
 * child is stopped only there (`reclaim`, `replace`, `adopt`); this side never signals one.
 */
import { app } from 'electron'
import { makeHelper } from '../native'
import { log } from '../shell-state'

/** config.json, as the Swift app writes it (WalnutConfig in desktop/main.swift). */
export interface Setup {
  walnutHome: string
  walnutSourceDir: string
  runtimeDir?: string
  appBuiltCheckout?: string
}

export interface Runtime {
  dir: string
  /** The `walnut` in use, through its link. */
  link: string
  installed: boolean
  version: string | null
  /** The release this app carries for this Mac. */
  carried: string | null
  /** The carried one goes over the installed one before the server starts. */
  upgrade: boolean
  /** A setup uses the copy it found as it is. */
  keepsFound: boolean
  serving: 'self-update' | 'move-archive' | 'none'
}

export interface Launch { executable: string; arguments: string[]; directory: string; env: Record<string, string> }
export interface Holder { pid: number; port: number | null }
/** none: not a server this app may stop. stale: the kept pid is another program now. alive: it did not end. */
export interface Stopped { state: 'none' | 'stale' | 'gone' | 'alive'; pid?: number }
export interface Installed { ok: boolean; output: string; installed: boolean; version: string | null }
export interface InstallStep { status: string; fraction: number | null }
export interface UpdateAnswer { state: UpdateState; installable: boolean; checked?: boolean; accepted?: boolean; completed?: boolean; failed?: boolean; /** Not accepted, for this reason. */ why?: string; /** The person called it off. */ cancelled?: boolean }
/** AppUpdateState in desktop/AppUpdateMachine.swift; the page has the whole of it (web/src/hooks/useAppUpdate.ts). */
export interface UpdateState {
  enabled: boolean
  status: string
  currentVersion: string
  availableVersion: string | null
  downloadedVersion: string | null
  downloadPercent: number | null
  message: string | null
  errorContext: string | null
  disabledReason: string | null
  /** The previous Mac app, in the newest release known to have it (AppOtherEdition). */
  otherEdition?: { edition: string; available: boolean; minMacos?: string; version?: string; step?: 'downloading' | 'downloaded'; didNotStart?: boolean } | null
}
export type UpdateOp = 'getState' | 'check' | 'download' | 'install' | 'downloadEdition' | 'changeEdition'

export interface Core {
  saved(setup: Setup): Promise<'none' | 'runs' | 'old-app'>
  folder(path: string): Promise<'checkout' | 'old-app' | 'data' | 'empty'>
  runtime(dir: string | null): Promise<Runtime>
  /** Rejects with words for the person when this setup cannot be started. */
  launch(setup: Setup, port: number): Promise<Launch>
  holder(home: string, not: number[]): Promise<Holder | null>
  isServer(pid: number): Promise<boolean>
  reclaim(setup: Setup, port: number, recorded: number | null): Promise<Stopped>
  replace(home: string, port: number, problems: string): Promise<Stopped>
  adopt(home: string, recorded: number | null, ports: number[]): Promise<{ moves: boolean; source: string; removeLater: boolean; stopped: number[] }>
  /** True: the checkout is gone or not ours, forget it. */
  removeCheckout(setup: Setup): Promise<boolean>
  walnutCommand(setup: Setup | null, asked: boolean): Promise<string | null>
  install(what: 'setup' | 'upgrade' | 'move', dir: string): Promise<Installed>
  stopInstall(): void
  plannedRestart(home: string): Promise<void>
  update(op: UpdateOp, home: string | null): Promise<UpdateAnswer>
  /** This version shows a window, or was quit: apply-update.sh deletes the one before it. */
  started(): void
  releasePage(version: string): Promise<string | null>
}

export interface CoreEvents {
  installStep(step: InstallStep): void
  updateState(state: UpdateState): void
  /** The swap waits for this app to end; its server gets this long. */
  quitForUpdate(seconds: number): void
}

/** An install or a download ends by itself, however slow the network. */
const LONG = 24 * 3_600_000
/** A stop gives the server eight seconds, a look at an old checkout runs git. */
const SLOW = 60_000

/** A test runs a stand-in, never in a packaged app. */
function program(): { command: string; args: string[] } | null {
  const standIn = !app.isPackaged && process.env.WALNUT_DESKTOP_CORE
  if (standIn) return { command: process.env.WALNUT_DESKTOP_CORE_NODE ?? 'node', args: [standIn] }
  // process.execPath is the launcher: the program macOS started.
  return process.platform === 'darwin' && app.isPackaged ? { command: process.execPath, args: ['--app-core'] } : null
}

export function startCore(events: CoreEvents): Core {
  const run = program()
  let started = false
  const helper = run && makeHelper({
    name: 'Walnut', ...run, log,
    // One that died with this unread leaves the update waiting, and an app in use would be taken out.
    greeting: () => (started ? [{ op: 'started' }] : []),
    onEvent: (event, f) => {
      if (event === 'install') events.installStep({ status: String(f.status), fraction: typeof f.fraction === 'number' ? f.fraction : null })
      else if (event === 'update') events.updateState(f.state as UpdateState)
      else if (event === 'quit-for-update') events.quitForUpdate(Number(f.seconds) || 5)
    },
  })
  helper?.keep(true)
  app.on('quit', () => helper?.stop())
  const ask = <T>(op: string, body?: unknown, deadline?: number): Promise<T> => (
    helper ? helper.ask(op, body, deadline) as Promise<T> : Promise.reject(new Error('This copy of Walnut cannot set up or start Walnut.')))
  return {
    saved: (setup) => ask('saved', { setup }),
    folder: (path) => ask('folder', { path }),
    runtime: (dir) => ask('runtime', { dir }),
    launch: (setup, port) => ask('launch', { setup, port }, SLOW),
    holder: (home, not) => ask('holder', { home, not }),
    isServer: (pid) => ask('is-server', { pid }),
    reclaim: (setup, port, recorded) => ask('reclaim', { setup, port, recorded }, SLOW),
    replace: (home, port, problems) => ask('replace', { home, port, problems }, SLOW),
    adopt: (home, recorded, ports) => ask('adopt', { home, recorded, ports }, 2 * SLOW),
    removeCheckout: (setup) => ask('remove-checkout', { setup }, LONG),
    walnutCommand: (setup, asked) => ask('walnut-command', { setup, asked }, SLOW),
    install: (what, dir) => ask('install', { what, dir }, LONG),
    stopInstall: () => helper?.tell('install-stop'),
    plannedRestart: (home) => ask('planned-restart', { home }, 2000),
    update: (op, home) => ask('update', { op, home }, op === 'getState' ? undefined : LONG),
    started: () => {
      started = true
      ask('started').catch((err: Error) => log('start_not_said', { error: err.message }))
    },
    releasePage: (version) => ask('update', { op: 'release', version }),
  }
}
