/**
 * A machine's daemon under a service launcher, as named operations of machine-ops.ts (OPS spreads launcherOps): the
 * cross-machine rehearsal's door world plays H's launcher with them (remote-world.ts WorldOptions.doorHost). Like every
 * machine operation they see only the computer they run on; the process handling (handles, recorded starts, the stop
 * by pid) is machine-ops.ts's own, passed in.
 */
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'

/** What the launcher operations take from machine-ops.ts (passed in: no import cycle). */
export interface LauncherDeps {
  /** Keep a process under a new handle (`<prefix>-<n>`; stopKept and stopAllKept stop it): the handle. */
  keep(prefix: string, k: { readonly pid: number; stop(): Promise<void> }): string
  /** Stop a kept process and forget its handle. */
  stopKept(handle: string): Promise<void>
  /** A process started here, for the cleanup and for stopOne's check that a pid is still that process. */
  recordStart(what: string, pid: number | undefined, argv: string[]): void
  /** SIGTERM, then SIGKILL after `graceMs`, each only while the pid is still the process started here. */
  stopOne(pid: number, graceMs: number): Promise<boolean>
  /** The sockets processes under `root` listen on (OPS.listenersUnder). */
  listenersUnder(root: string): Array<{ pid: number; addr: string }>
}

/** What a switch of a launcher's host to its one Walnut service found (serveLauncher). */
export interface ServeResult {
  ok: boolean
  why: string
  /** The follower spec it serves (the install root's host-server/), the home it follows, and its data dir and run dir (its log). */
  spec?: string
  home?: string
  dataDir?: string
  runDir?: string
  /** The entry that ran as the daemon, and the one that serves now: daemon.pid names it, and it listens on the spec's port. */
  before?: number | null
  pid?: number
  port?: number
  listens?: string[]
}

/** A service launcher this machine plays (startLauncher): its install root, its daemon dir, the entry running now and every one it started. */
interface Launcher { state: string; dir: string; root: string; now(): number | null; starts: number[]; stopped: boolean }

/** The pid a daemon dir's daemon.pid names (its first number), or null. */
function daemonPidIn(dir: string): number | null {
  try { const n = Number(/\d+/.exec(fs.readFileSync(path.join(dir, 'daemon.pid'), 'utf8'))?.[0]); return Number.isInteger(n) && n > 1 ? n : null } catch { return null }
}

export function launcherOps(d: LauncherDeps) {
  const launchers = new Map<string, Launcher>()
  return {
    /**
     * This machine's daemon under a service launcher, played here as tests/helpers/replica-cluster.ts plays it
     * (startHostLauncher): `<bun> one-service-runner.ts --service`, what the compiled file's `--service` runs, from
     * source, started again a second after each exit, cwd this machine's folder. Its install root `state` (its
     * service-mode.json, its follower specs, its launcher marks) is a folder of this machine. It runs as the session
     * daemon until the mode file names a Walnut whose follower spec it keeps; from then on each start is that Walnut's
     * one service here (service-entry.ts `serve`: the follower server holding the daemon runtime in its own process).
     * Every start is recorded; the stop ends the restarts, then the entry running now, by its pid. Kept here, its handle.
     */
    startLauncher: async (o: { dir: string; state: string; home: string; bin: string; log: string; env: Record<string, string> }): Promise<{ handle: string; port: number; pid: number }> => {
      const [{ SERVICE_RUNNER, windowEnv }, os] = await Promise.all([import('../../tests/helpers/replica-cluster.js'), import('node:os')])
      const launcherDir = path.join(o.state, 'launcher')
      for (const x of [o.dir, path.join(o.state, 'host-server'), launcherDir]) fs.mkdirSync(x, { recursive: true, mode: 0o700 })
      // The launcher's env, as replica-cluster.ts gives its entry: nothing of this process's own but PATH, TMPDIR and LANG.
      const env: Record<string, string> = {
        PATH: `${o.bin}${path.delimiter}${process.env.PATH ?? ''}`, HOME: o.home, TMPDIR: os.tmpdir(),
        ...(process.env.LANG ? { LANG: process.env.LANG } : {}),
        ...(process.env.BUN_INSTALL ? { BUN_INSTALL: process.env.BUN_INSTALL } : {}),
        WALNUT_DAEMON_DIR: o.dir, WALNUT_STREAMS_DIR: path.join(o.dir, 'streams'), WALNUT_SPAWN_JOURNAL: path.join(o.dir, 'spawn-journal.jsonl'),
        WALNUT_LEGACY_STREAMS_DIR: path.join(o.dir, 'no-legacy'), WALNUT_DAEMON_KEEP_SESSIONS: '1',
        WALNUT_DAEMON_STATE_DIR: o.state, WALNUT_DAEMON_SUPERVISOR: 'launcher', WALNUT_LAUNCHER_DIR: launcherDir,
        WALNUT_TEST_SERVICE_DAEMON: '1', ...windowEnv(), ...o.env,
      }
      const argv = [process.execPath, SERVICE_RUNNER, '--service']
      let current: number | null = null
      const l: Launcher = { state: o.state, dir: o.dir, root: o.home, now: () => current, starts: [], stopped: false }
      const start = (): void => {
        const fd = fs.openSync(o.log, 'a', 0o600)
        const child = spawn(argv[0]!, argv.slice(1), { env, cwd: o.home, stdio: ['ignore', fd, fd] })
        fs.closeSync(fd)
        d.recordStart('launcher-entry', child.pid, argv)
        if (child.pid) { l.starts.push(child.pid); current = child.pid }
        // The launcher's backoff for an entry that ended: a second.
        child.once('exit', () => { if (current === child.pid) current = null; if (!l.stopped) setTimeout(() => { if (!l.stopped) start() }, 1_000).unref() })
      }
      start()
      const handle = d.keep('launcher', {
        get pid() { return current ?? 0 },
        stop: async () => { l.stopped = true; const pid = current; if (pid) await d.stopOne(pid, 20_000).catch(() => {}) },
      })
      launchers.set(handle, l)
      // Up: its door published, by the entry running now.
      for (const deadline = Date.now() + 90_000; ; await new Promise((r) => setTimeout(r, 250))) {
        const pid = current
        if (pid && daemonPidIn(o.dir) === pid && fs.existsSync(path.join(o.dir, 'daemon.port'))) return { handle, port: Number(fs.readFileSync(path.join(o.dir, 'daemon.port'), 'utf8').trim()), pid }
        if (Date.now() > deadline) { await d.stopKept(handle); throw new Error(`the launcher's entry did not publish its door in 90 s (${o.log})`) }
      }
    },
    /**
     * The launcher's host switched to its one Walnut service as `walnut daemon update --serve` switches it: once the
     * daemon keeps a follower spec of Walnut `walnutId` (the leader set its follower up), the mode file names that home
     * and this runtime (service-mode.ts nextServiceMode, writeServiceMode), and the daemon entry ends; the launcher starts
     * the entry again, which serves. Done when daemon.pid names the new entry and that entry listens on the spec's port.
     */
    serveLauncher: async (handle: string, o: { walnutId: string; timeoutMs: number }): Promise<ServeResult> => {
      const l = launchers.get(handle)
      if (!l) return { ok: false, why: `no launcher ${handle}` }
      const { followerSpecsOfWalnut, nextServiceMode, readServiceMode, writeServiceMode } = await import('../../src/binary/service-mode.js')
      const deadline = Date.now() + o.timeoutMs
      const wait = () => new Promise((r) => setTimeout(r, 500))
      let found: { file: string; home: string; port: number; dataDir: string; runDir: string } | null = null
      while (!found) {
        const s = followerSpecsOfWalnut(l.state, o.walnutId).find((x) => typeof x.saved.spec?.home === 'string' && typeof x.saved.token === 'string')
        const spec = s?.saved.spec as { home: string; port?: unknown; cwd?: unknown; env?: Record<string, unknown> } | undefined
        if (s && spec) found = { file: s.file, home: spec.home, port: Number(spec.port), dataDir: String(spec.cwd ?? ''), runDir: String(spec.env?.WALNUT_DAEMON_DIR ?? '') }
        else if (Date.now() > deadline) return { ok: false, why: `no follower spec of Walnut ${o.walnutId} in ${path.join(l.state, 'host-server')} after ${o.timeoutMs} ms` }
        else await wait()
      }
      const read = readServiceMode(l.state)
      const next = nextServiceMode('mode' in read ? read.mode : null, { home: found.home, on: true }, process.execPath)
      writeServiceMode(l.state, next.mode)
      const before = l.now()
      if (before) await d.stopOne(before, 20_000)
      const out: ServeResult = { ok: false, why: '', spec: found.file, home: found.home, dataDir: found.dataDir, runDir: found.runDir, before, port: found.port }
      for (;;) {
        const pid = l.now()
        const listens = pid && pid !== before && daemonPidIn(l.dir) === pid ? d.listenersUnder(l.root).filter((x) => x.pid === pid).map((x) => x.addr) : []
        if (pid && listens.some((a) => a.endsWith(`:${found.port}`))) return { ...out, ok: true, pid, listens }
        if (Date.now() > deadline) return { ...out, why: `no entry after ${before ?? 'none'} holds the runtime and listens on ${found.port} after ${o.timeoutMs} ms${next.note ? ` (${next.note})` : ''}`, ...(pid ? { pid, listens } : {}) }
        await wait()
      }
    },
    /** Every entry a launcher started (in order) and the one running now. */
    launcherEntries: (handle: string): { starts: number[]; now: number | null } => { const l = launchers.get(handle); return { starts: [...(l?.starts ?? [])], now: l?.now() ?? null } },
  }
}
