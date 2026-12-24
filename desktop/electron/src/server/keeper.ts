/**
 * The Walnut server this app shows: the one that runs already, else one it starts, starts again
 * when it dies, and stops as it quits. Step for step the Swift app's (Server Management in
 * desktop/main.swift, named by each); scripts/leader-switch/mac-app-replay.ts says it in one page.
 *
 * What it must never do: start a second server beside one that owns the data folder, or stop one
 * that is not its own child. So it looks for the lock's holder first, it asks core.ts for every stop
 * of another process, and when that look fails it says so instead of starting one.
 *
 * No Electron here: tests/desktop/electron-server.test.ts runs it against stand-in servers.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import net from 'node:net'
import os from 'node:os'
import type { Core, Holder, Launch, Setup } from './core'
import { busyWords, comesBack, endedSessionProblems, exitWords, gaveUpWords, portInUse, RestartPolicy, tail, timeoutWords } from './rules'
import type { SetupStore } from './store'

/** Milliseconds; a test shortens them. */
export const CLOCKS = { check: 2000, startup: 180_000, holderPoll: 2000, holderAsk: 5000, readyPoll: 500, ready: 30_000, sessionAsk: 10_000, sessionAgain: 90_000, second: 1000, stop: 20_000, gone: 5000 }
const OUTPUT_MAX = 262_144
const MAX_REDISCOVERIES = 3

export interface KeeperOptions {
  core: Pick<Core, 'holder' | 'isServer' | 'launch' | 'plannedRestart' | 'reclaim' | 'replace'>
  store: SetupStore
  ports: number[]
  log(event: string, fields?: Record<string, unknown>): void
  /** A server is being looked for, waited for or started: the window says so. */
  waiting(words: string, retry?: boolean): void
  failed(words: string): void
  /** A server answers on this port: show it. */
  open(port: number): void
  /** The server this app started listens (once per start), and it has answered. */
  listens(setup: Setup): void
  served(setup: Setup): void
  clocks?: Partial<typeof CLOCKS>
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
const running = (child: ChildProcess): boolean => child.exitCode === null && child.signalCode === null

async function get(url: string, ms: number): Promise<{ status: number; text: string } | null> {
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(ms) })
    return { status: r.status, text: await r.text() }
  } catch { return null }
}

/** Whether something listens there, on either address the console's `localhost` means. Null: not told (no answer in time from a server too busy, another error). */
async function listensOn(port: number): Promise<boolean | null> {
  const told = await Promise.all(['127.0.0.1', '::1'].map((host) => new Promise<string>((resolve) => {
    const socket = net.connect({ port, host })
    const say = (what: string): void => { socket.destroy(); resolve(what) }
    socket.setTimeout(1000, () => say('late'))
    socket.once('connect', () => say('open'))
    socket.once('error', (err: NodeJS.ErrnoException) => say(err.code ?? ''))
  })))
  if (told.includes('open')) return true
  return !told.includes('late') && told.includes('ECONNREFUSED') ? false : null
}

export class ServerKeeper {
  /** The port of the server on show; null while there is none. */
  port: number | null = null
  private setup: Setup | null = null
  /** The port `open` was last told, until a server starts there anew. */
  private opened: number | null = null
  /** A server of ours that was told to stop: it answers until it is gone. */
  private stopping: ChildProcess | null = null
  /** One search or start at a time: a newer one makes what an older one was waiting for end there. */
  private run = 0
  private child: ChildProcess | null = null
  /** The server on show is `child`, not one that ran already. */
  private owns = false
  private readyAt: number | null = null
  private lastStarted: number | null = null
  private recovering = false
  private readonly policy = new RestartPolicy()
  private rediscoveries = 0
  private replacedEnded = false
  private lastOutput = ''
  private quitting = false
  private readonly c: typeof CLOCKS

  constructor(private readonly o: KeeperOptions) { this.c = { ...CLOCKS, ...o.clocks } }

  /** startServer: from the lock's holder, over the ports, to a server of our own. */
  start(setup: Setup): void {
    this.setup = setup
    this.port = null
    this.begin(async (run) => {
      await this.stopped(run)
      if (!this.past(run)) await this.discover(run, setup)
    })
  }

  /** retryStart: a server of ours is stopped, and all counts start over. */
  retry(setup: Setup): void {
    this.reset()
    this.start(setup)
  }

  /** resetConfig: the same, and nothing is started. */
  reset(): void {
    this.stop()
    this.policy.reset()
    this.rediscoveries = 0
  }

  /** A window wants its page: the first one, one opened again, or one whose load failed. `open` says when. */
  again(): void {
    const { port, run } = this
    // Whoever looks for a server or starts one says so by itself.
    if (port === null || this.opened !== port) return
    this.watch(run, (async () => {
      const there = await this.answers(port)
      if (this.past(run) || this.port !== port) return
      if (there) return this.show(port)
      this.begin((now) => this.waitAgain(now, port))
    })())
  }

  /**
   * The server on show does not answer. One of ours is started again when it ends. Another one is waited
   * for as long as it lives; once it is gone (nothing listens, nobody holds the data folder, and it did
   * not say that another takes its place) the search starts over.
   */
  private async waitAgain(run: number, port: number): Promise<void> {
    this.o.waiting('Walnut does not answer. Waiting for it...', true)
    let goneAt: number | null = null
    while (!this.past(run)) {
      if (await this.answers(port)) return this.past(run) ? undefined : this.show(port)
      if (!this.owns && this.setup) {
        if (await this.isGone(this.setup, port)) goneAt ??= Date.now()
        else goneAt = null
        if (this.past(run)) return
        if (goneAt !== null && Date.now() - goneAt >= this.c.gone) {
          this.o.log('attached_server_gone', { port })
          this.port = null
          return this.discover(run, this.setup)
        }
      }
      await sleep(this.c.readyPoll)
    }
  }

  private async isGone(setup: Setup, port: number): Promise<boolean> {
    if (await listensOn(port) !== false || comesBack(setup.walnutHome)) return false
    // A look that failed proves nothing.
    return this.holder(setup).then((h) => h === null, () => false)
  }

  private async answers(port: number): Promise<boolean> { return (await get(`http://localhost:${port}`, this.c.holderAsk))?.status === 200 }

  private show(port: number): void { this.opened = port; this.o.open(port) }

  /** Our last server answers until it has ended: a search meanwhile would take it for another's. */
  private async stopped(run: number): Promise<void> {
    const child = this.stopping
    if (!child || !running(child)) return
    this.o.waiting('Waiting for the Walnut server to stop...')
    await Promise.race([new Promise((r) => child.once('exit', r)), sleep(this.c.stop)])
    // `reclaim` stops the one on record.
    if (running(child) && child.pid && !this.past(run)) this.o.store.keepPid(child.pid)
  }

  /** stopServer: only the server this app started and saw listen. One still starting goes on, its pid on record: the next start takes it back. */
  stop(): ChildProcess | null {
    const child = this.owns && this.child && running(this.child) ? this.child : null
    this.o.log('server_stop_requested', { owned: this.owns, port: this.port ?? 'none' })
    this.run++
    this.child = null
    this.owns = false
    this.port = null
    this.readyAt = null
    this.recovering = false
    if (!child) return null
    child.kill('SIGTERM')
    this.stopping = child
    this.o.store.clearPid()
    setTimeout(() => { if (running(child)) child.kill('SIGINT') }, 3000).unref()
    return child
  }

  /** Our server ends after the app. Its pid stays on record: an app opened again at once must not show it as another's. */
  quit(): void {
    this.quitting = true
    const child = this.stop()
    if (child?.pid) this.o.store.keepPid(child.pid)
  }

  /**
   * stopServerForUpdate: the server gets `ms` to end before the app is swapped. One still running
   * then keeps its pid on record, so the new app takes it back as its own instead of attaching to it.
   */
  async stopForUpdate(ms: number): Promise<void> {
    this.quitting = true
    if (this.owns && this.setup) await this.o.core.plannedRestart(this.setup.walnutHome).catch(() => {})
    const child = this.stop()
    this.o.log('app_update_stopping_server', { owned: child !== null })
    if (!child) return
    await Promise.race([new Promise((r) => child.once('exit', r)), sleep(ms)])
    if (!running(child) || !child.pid) return
    this.o.store.keepPid(child.pid)
    this.o.log('app_update_server_still_running', { pid: child.pid })
  }

  private past(run: number): boolean { return run !== this.run || this.quitting }

  private begin(work: (run: number) => Promise<void>): void {
    const run = ++this.run
    this.watch(run, work(run))
  }

  private watch(run: number, work: Promise<void>): void {
    void work.catch((err: Error) => {
      if (this.past(run)) return
      this.o.log('server_search_failed', { error: err.message })
      this.o.failed(`Walnut could not look for its server on this Mac: ${err.message}`)
    })
  }

  /** liveLockHolder. Never a server this app started: one that hung is being stopped, one left behind is taken back by `reclaim`. */
  private holder(setup: Setup): Promise<Holder | null> {
    return this.o.core.holder(setup.walnutHome, [this.lastStarted, this.o.store.pid()].filter((p) => p !== null))
  }

  private async discover(run: number, setup: Setup, waited = false): Promise<void> {
    this.o.log('server_discovery_started')
    const holder = await this.holder(setup)
    if (this.past(run)) return
    if (holder) return this.waitFor(run, setup, holder)
    // checkExistingServer
    for (const [index, port] of this.o.ports.entries()) {
      this.o.waiting(`Checking port ${port}...`)
      const there = (await get(`http://localhost:${port}`, this.c.check))?.status === 200
      if (this.past(run)) return
      if (!there) continue
      const own = await this.o.core.reclaim(setup, port, this.o.store.pid())
      if (own.state === 'stale') this.o.store.clearPid()
      if (own.state === 'gone') this.o.store.clearPid(own.pid)
      if (this.past(run)) return
      return own.state === 'gone' || own.state === 'alive' ? this.launch(run, setup, index) : this.attachChecked(run, setup, port)
    }
    if (!waited && await this.lastOneEnds(run)) return this.past(run) ? undefined : this.discover(run, setup, true)
    return this.past(run) ? undefined : this.launch(run, setup, 0)
  }

  /** The server of the last run of this app is there still and answers no page: it is stopping, or starting. True once it ended, answers, or had its time. */
  private async lastOneEnds(run: number): Promise<boolean> {
    const pid = this.o.store.pid()
    const there = (): Promise<boolean> => this.o.core.isServer(pid!).catch(() => false)
    if (pid === null || !await there()) return false
    this.o.log('last_server_waited_for', { pid })
    this.o.waiting('Waiting for the Walnut server to stop...')
    for (const end = Date.now() + this.c.stop; Date.now() < end && !this.past(run) && await there();) {
      for (const port of this.o.ports) if (await this.answers(port)) return true
      await sleep(this.c.readyPoll)
    }
    return true
  }

  /** waitForRunningServer */
  private async waitFor(run: number, setup: Setup, holder: Holder): Promise<void> {
    const { pid } = holder
    let { port } = holder
    this.o.log('running_server_wait_started', { pid, port: port ?? 'unknown' })
    this.o.waiting(busyWords(pid, port))
    const began = Date.now()
    while (Date.now() - began < this.c.startup) {
      // No answer is no proof that it ended.
      const alive = await this.o.core.isServer(pid).catch(() => true)
      if (this.past(run)) return
      if (!alive) {
        this.o.log('running_server_gone', { pid })
        if (this.rediscoveries++ < MAX_REDISCOVERIES) return this.discover(run, setup)
        return this.o.failed('Walnut kept stopping while it started. Retry starts it again.')
      }
      // One still booting has not written its port yet. Only the lock says which is its own.
      if (port === null) {
        const now = await this.holder(setup)
        if (now?.pid === pid) port = now.port
      }
      if (port !== null && (await get(`http://localhost:${port}`, this.c.holderAsk))?.status === 200) {
        if (this.past(run)) return
        this.o.log('running_server_answered', { pid, port, waitedSec: Math.round((Date.now() - began) / 1000) })
        return this.attachChecked(run, setup, port)
      }
      await sleep(this.c.holderPoll)
      if (this.past(run)) return
    }
    this.o.log('running_server_wait_timed_out', { pid })
    this.o.failed(gaveUpWords(pid, port, Math.round(this.c.startup / 60_000)))
  }

  private attach(port: number): void {
    this.o.log('existing_server_attached', { port })
    this.rediscoveries = 0
    this.policy.reset()
    this.recovering = false
    this.owns = false
    this.port = port
    this.readyAt = null
    this.show(port)
  }

  /**
   * attachExistingServer: the console opens first. Beside it the server is asked whether its login
   * session has ended (it then cannot reach other hosts, and only a process of the current session
   * can start one that does): replaced once per launch, looked at again once after a while.
   */
  private async attachChecked(run: number, setup: Setup, port: number): Promise<void> {
    this.attach(port)
    if (this.replacedEnded || !ownSessionWorks()) return
    for (const asks of [3, 2]) {
      if (asks === 2) await sleep(this.c.sessionAgain)
      if (this.past(run) || this.port !== port) return
      const problems = await this.sessionProblems(port, asks)
      if (this.past(run) || this.port !== port) return
      if (problems.length) return this.replaceEnded(run, setup, port, problems)
    }
  }

  private async sessionProblems(port: number, asks: number): Promise<string[]> {
    for (let i = 0; i < asks; i++) {
      const r = await get(`http://localhost:${port}/api/config`, this.c.sessionAsk)
      if (r?.status === 200) return endedSessionProblems(r.text)
    }
    return []
  }

  private async replaceEnded(run: number, setup: Setup, port: number, problems: string[]): Promise<void> {
    this.replacedEnded = true
    this.port = null
    this.o.waiting('Walnut was left running in a login session that ended. Restarting it...')
    const old = await this.o.core.replace(setup.walnutHome, port, problems.join(','))
    if (this.past(run)) return
    if (old.state !== 'gone') return this.attach(port)
    this.o.store.clearPid(old.pid)
    return this.launch(run, setup, Math.max(0, this.o.ports.indexOf(port)))
  }

  /** tryStartServerOnPort */
  private async launch(run: number, setup: Setup, index: number): Promise<void> {
    const port = this.o.ports[index]
    if (port === undefined) {
      return this.startFailed(run, setup, `Could not start the Walnut server on ports ${this.o.ports.join(', ')}.${this.lastOutput ? `\n\nLast server output:\n${this.lastOutput}` : ''}`)
    }
    // Whoever answers there keeps it. A server's own bind does not tell: on a Mac it gets a port another program
    // has on ::1 only, and `localhost` then opens that program. Looked at twice: one that ends may still hold it.
    if (await listensOn(port) && (await sleep(this.c.readyPoll), await listensOn(port))) {
      if (this.past(run)) return
      this.o.log('server_port_taken', { port })
      return this.launch(run, setup, index + 1)
    }
    if (this.past(run)) return
    this.o.waiting(`Starting server on port ${port}...`)
    let how: Launch
    try { how = await this.o.core.launch(setup, port) } catch (err) { return this.startFailed(run, setup, (err as Error).message) }
    if (this.past(run)) return
    this.o.log('server_spawn_attempted', { port, runtime: how.executable })
    const child = spawn(how.executable, how.arguments, { cwd: how.directory, env: { ...process.env, ...how.env }, stdio: ['ignore', 'pipe', 'pipe'] })
    this.child = child
    this.lastStarted = child.pid ?? null
    if (child.pid) {
      this.o.store.keepPid(child.pid)
      this.o.log('server_process_started', { pid: child.pid, port })
    }
    let output = ''
    let listens = false
    /** Told as a failure once, by the exit, the deadline or the spawn. */
    let settled = false
    const current = (): boolean => this.child === child

    const deadline = setTimeout(() => {
      if (listens || settled || !current()) return
      settled = true
      this.child = null
      this.lastOutput = tail(output)
      this.o.log('server_startup_timed_out', { port })
      child.kill('SIGTERM')
      this.watch(run, this.startFailed(run, setup, timeoutWords(Math.round(this.c.startup / 1000), output)))
    }, this.c.startup)
    const read = (chunk: string): void => {
      output = (output + chunk).slice(-OUTPUT_MAX)
      if (listens || settled || !current() || !output.includes(`listening on http://localhost:${port}`)) return
      listens = true
      clearTimeout(deadline)
      this.o.log('server_port_confirmed', { port })
      this.owns = true
      this.opened = null
      this.port = port
      this.readyAt = Date.now()
      this.recovering = false
      this.o.listens(setup)
      this.watch(run, this.showOnceReady(run, setup, port))
    }
    for (const pipe of [child.stdout, child.stderr]) { pipe.setEncoding('utf8'); pipe.on('data', read) }

    child.once('error', (err) => {
      clearTimeout(deadline)
      if (settled || child.pid) return
      settled = true
      this.child = null
      this.o.log('server_spawn_failed', { port, error: err.message })
      this.watch(run, this.startFailed(run, setup, `Failed to start server: ${err.message}`))
    })
    child.once('exit', (code, signal) => {
      clearTimeout(deadline)
      this.o.log('server_process_exited', { port, status: code ?? signal ?? '' })
      if (child.pid) this.o.store.clearPid(child.pid)
      // What it said last is still in the pipe; something it left running may hold that open.
      void Promise.race([new Promise((r) => child.once('close', r)), sleep(500)]).then(() => {
        const ours = current()
        if (ours) this.child = null
        if (listens) {
          // shouldAutomaticallyRestartServer
          if (!ours || !this.owns || this.quitting) return
          const healthyFor = this.readyAt && Date.now() - this.readyAt
          this.port = null
          this.readyAt = null
          this.owns = false
          return this.recover(setup, 'owned_process_exited', healthyFor, `The Walnut server exited with code ${code ?? signal}.`)
        }
        if (settled) return
        settled = true
        this.lastOutput = tail(output)
        if (this.past(run)) return
        // Only a port in use is worth the next port: anything else fails the same on every one.
        if (portInUse(output)) return this.watch(run, this.launch(run, setup, index + 1))
        this.watch(run, this.startFailed(run, setup, exitWords(code ?? signal ?? '', output, setup.runtimeDir
          ? 'Reset Setup... and Get Started again downloads a fresh copy (your data stays).'
          : 'This is usually a stale build. In the source directory run:\n    bun run web:build')))
      })
    })
  }

  /** pollForServer */
  private async showOnceReady(run: number, setup: Setup, port: number): Promise<void> {
    this.o.waiting(`Server found on port ${port}, waiting for it to be ready...`)
    const until = Date.now() + this.c.ready
    while (Date.now() < until) {
      const up = (await get(`http://localhost:${port}`, this.c.check))?.status === 200
      if (this.past(run) || this.port !== port) return
      if (up) {
        this.show(port)
        return this.o.served(setup)
      }
      await sleep(this.c.readyPoll)
    }
    if (!this.past(run)) await this.startFailed(run, setup, `Server started on port ${port} but never became ready.`)
  }

  /** handleServerStartupFailure: a server that owns the data folder turns it into a wait for that one. */
  private async startFailed(run: number, setup: Setup, words: string): Promise<void> {
    const holder = await this.holder(setup).catch(() => null)
    if (this.past(run)) return
    if (holder) {
      this.o.log('startup_failure_running_server', { pid: holder.pid })
      return this.waitFor(run, setup, holder)
    }
    if (this.recovering) return this.recover(setup, 'recovery_start_failed', null, words)
    this.o.failed(words)
  }

  /** scheduleServerRecovery */
  private recover(setup: Setup, reason: string, healthyForMs: number | null, detail: string): void {
    if (this.quitting) return
    const seconds = this.policy.next(healthyForMs)
    if (seconds === null) {
      this.recovering = false
      this.o.log('server_auto_restart_exhausted', { reason, attempts: this.policy.attempts })
      return this.o.failed(`Walnut could not keep the server running after ${this.policy.attempts} automatic restart attempts.\n\n${detail}`)
    }
    this.recovering = true
    this.o.log('server_auto_restart_scheduled', { reason, attempt: this.policy.attempts, delay_seconds: seconds })
    this.o.waiting(`Server stopped. Restarting in ${seconds} second${seconds === 1 ? '' : 's'}...`)
    this.begin(async (run) => {
      await sleep(seconds * this.c.second)
      if (!this.past(run)) await this.discover(run, setup)
    })
  }
}

/** ServerLoginSession.ownSessionWorks: this app can look up its own user. */
function ownSessionWorks(): boolean {
  try { return os.userInfo().username !== '' } catch { return false }
}
