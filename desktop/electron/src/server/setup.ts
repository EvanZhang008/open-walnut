/**
 * Which Walnut this app runs, and the first launch that puts one in place: install.sh from the
 * release the app carries or from GitHub, a folder the person has already, Reset Setup. The Swift
 * app's Setup in desktop/main.swift, named by each. No Electron here (electron-server.test.ts).
 */
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import type { Core, Setup as Kept } from './core'
import type { ServerKeeper } from './keeper'
import type { SetupStore } from './store'

export interface SetupScreens {
  /** The two ways to begin. */
  choose(): void
  /** An install: `existing` offers a folder instead. */
  installing(words: string, detail: string, existing: boolean): void
  waiting(words: string): void
  failed(words: string, details?: string): void
  /** The folder the person picks; null when they close the panel. */
  pickFolder(start: string): Promise<string | null>
  /** "No Walnut Here Yet": true for Set Up Now. */
  setUpHere(): Promise<boolean>
}

export interface SetupOptions {
  core: Core
  store: SetupStore
  keeper: Pick<ServerKeeper, 'start' | 'retry' | 'reset'>
  ports: number[]
  /** NSHomeDirectory: where ~/.open-walnut is. */
  userHome: string
  screens: SetupScreens
  log(event: string, fields?: Record<string, unknown>): void
}

const AGAIN = 'https://github.com/EvanZhang008/open-walnut/releases/latest'

export class WalnutSetup {
  current: Kept | null = null
  /** What Retry does while nothing is set up yet: the setup that failed again. */
  private retrySetup: (() => void) | null = null
  /** The person left a setup for another: what the first one still answers is not heard. */
  private turn = 0
  private updated = false
  private removing = false

  constructor(private readonly o: SetupOptions) {}

  private get dataHome(): string { return path.join(this.o.userHome, '.open-walnut') }

  /** One setup at a time; what goes wrong in it is on the screen, with Retry. */
  private take(work: (current: () => boolean) => Promise<void>): void {
    const turn = ++this.turn
    this.retrySetup = () => this.take(work)
    const current = (): boolean => turn === this.turn
    void work(current).catch((err: Error) => {
      if (!current()) return
      this.o.log('setup_failed', { error: err.message })
      this.o.screens.failed(err.message)
    })
  }

  /** The end of applicationDidFinishLaunching. */
  begin(): void {
    this.take(async (current) => {
      const kept = this.o.store.setup()
      const what = kept ? await this.o.core.saved(kept) : 'none'
      if (!current()) return
      if (what === 'old-app') return this.adopt(kept!.walnutHome)
      if (what === 'none') return this.fresh()
      this.current = kept
      this.o.screens.waiting('Starting Walnut server...')
      // An updated app carries a newer Walnut than the one installed: that goes in first.
      const runtime = kept!.runtimeDir ? await this.o.core.runtime(kept!.runtimeDir) : null
      if (!current()) return
      if (runtime?.upgrade) await this.upgrade(runtime.dir, runtime.version ?? 'unknown', runtime.carried!)
      if (current()) this.o.keeper.start(kept!)
    })
  }

  /** startFreshSetup: Get Started, and every first launch. */
  fresh(): void { this.install(this.dataHome, true) }

  /** installRuntime */
  private install(dataHome: string, offerExisting: boolean, leftCheckout?: string): void {
    this.take(async (current) => {
      fs.mkdirSync(dataHome, { recursive: true })
      const found = await this.o.core.runtime(null)
      if (!current()) return
      const use = (): void => this.finish({ walnutHome: dataHome, walnutSourceDir: found.dir, runtimeDir: found.dir, ...(leftCheckout ? { appBuiltCheckout: leftCheckout } : {}) })
      if (found.keepsFound) {
        this.o.log('runtime_found', { dir: found.dir })
        return use()
      }
      this.o.screens.installing('Getting Walnut...', found.carried
        ? 'This takes a few seconds, the first time only.'
        : 'Walnut downloads itself once. After that it opens at once.', offerExisting)
      this.o.store.newInstallLog()
      this.o.log('runtime_install_started', { dir: found.dir, from: found.carried ? `carried ${found.carried}` : 'download' })
      const done = await this.o.core.install('setup', found.dir)
      if (!current()) return
      this.o.store.addToInstallLog('install.sh', done.output)
      this.o.log('runtime_install_finished', { ok: String(done.ok) })
      if (done.ok && done.installed) return use()
      // A failed install.sh changes nothing: the copy found here still runs.
      if (!done.ok && found.installed && done.installed) {
        this.o.log('runtime_found_kept', { dir: found.dir })
        return use()
      }
      this.o.screens.failed(done.ok
        ? `The download finished, but Walnut is not in ${found.dir} where this app looks for it.`
        : found.carried
          ? `Walnut could not set itself up from this copy of the app. Download Walnut again from ${AGAIN}`
          : 'Walnut could not be downloaded. Check the internet connection and try again.', done.output)
    })
  }

  /** upgradeRuntime: a failure leaves the old copy, and the server starts either way. */
  private async upgrade(dir: string, from: string, to: string): Promise<void> {
    this.o.screens.waiting(`Updating Walnut to ${to}...`)
    this.o.log('runtime_upgrade_started', { from, to, dir })
    const done = await this.o.core.install('upgrade', dir).catch((err: Error) => ({ ok: false, output: err.message, version: null }))
    this.o.store.addToInstallLog(`install.sh (upgrade ${from} -> ${to})`, done.output)
    this.o.log('runtime_upgrade_finished', { ok: String(done.ok), installed: done.version ?? 'unknown' })
  }

  /** adoptOldAppLocation: `<home>/source`, where an older version of the installed app built a checkout. */
  private adopt(home: string): void {
    this.take(async (current) => {
      this.o.screens.waiting('Checking this Walnut setup...')
      const recorded = this.o.store.pid()
      const old = await this.o.core.adopt(home, recorded, this.o.ports)
      if (recorded !== null && old.stopped.includes(recorded)) this.o.store.clearPid(recorded)
      if (!current()) return
      if (old.moves) this.install(home, false, old.removeLater ? old.source : undefined)
      else this.finish({ walnutHome: home, walnutSourceDir: old.source })
    })
  }

  /** finishSetup */
  private finish(setup: Kept): void {
    this.current = setup
    this.o.store.save(setup)
    this.o.screens.waiting('Starting Walnut server...')
    this.o.keeper.start(setup)
  }

  /** pickExistingFolder. An install on the screen goes on until a folder is picked. */
  async useExisting(): Promise<void> {
    const at = await this.o.screens.pickFolder(fs.existsSync(this.dataHome) ? this.dataHome : this.o.userHome)
    if (!at) return
    const what = await this.o.core.folder(at)
    if (what === 'empty' && !(await this.o.screens.setUpHere())) return
    this.leave()
    if (what === 'old-app') return this.adopt(at)
    if (what !== 'checkout') return this.install(at, false)
    // A checkout runs as it is; its data is where every Walnut's is.
    fs.mkdirSync(this.dataHome, { recursive: true })
    this.finish({ walnutHome: this.dataHome, walnutSourceDir: at })
  }

  /** abandonInstall */
  private leave(): void { this.turn++; this.o.core.stopInstall() }

  /** retryStart */
  retry(): void {
    if (this.current) return this.o.keeper.retry(this.current)
    if (this.retrySetup) return this.retrySetup()
    this.o.screens.choose()
  }

  /** resetConfig, once the person said yes. */
  reset(): void {
    this.leave()
    this.o.keeper.reset()
    this.o.store.forget()
    this.current = null
    this.retrySetup = null
    this.o.screens.choose()
  }

  /** updateRuntimeInBackground: once per launch, while the server runs; its next start has the new one. */
  async updateBeside(setup: Kept): Promise<void> {
    if (this.updated || !setup.runtimeDir) return
    this.updated = true
    const runtime = await this.o.core.runtime(setup.runtimeDir)
    if (runtime.serving === 'move-archive') {
      this.o.log('runtime_archive_move_started', { from: runtime.version ?? 'unknown', dir: runtime.dir })
      const done = await this.o.core.install('move', runtime.dir)
      this.o.store.addToInstallLog(`install.sh (archive ${runtime.version ?? 'unknown'} -> newest file)`, done.output)
      this.o.log('runtime_archive_move_finished', { ok: String(done.ok), installed: done.version ?? 'unknown', output: done.output.slice(-2000) })
    } else if (runtime.serving === 'self-update') {
      const child = spawn(runtime.link, ['update', '--auto'], { cwd: runtime.dir, env: { ...process.env, OPEN_WALNUT_HOME: setup.walnutHome }, stdio: ['ignore', 'pipe', 'pipe'] })
      let output = ''
      for (const pipe of [child.stdout, child.stderr]) pipe.on('data', (d: Buffer) => { output = (output + d.toString()).slice(-2000) })
      child.once('error', (err) => this.o.log('runtime_update_failed', { error: err.message }))
      child.once('exit', (code, signal) => this.o.log('runtime_update_finished', { status: String(code ?? signal), output }))
      this.o.log('runtime_update_started', { pid: child.pid })
    }
  }

  /** removeAppBuiltCheckoutIfServed: only once a server this app started from the new Walnut has served. */
  async removeOldCheckout(setup: Kept): Promise<void> {
    if (!setup.appBuiltCheckout || !setup.runtimeDir || this.removing) return
    this.removing = true
    try {
      if (!await this.o.core.removeCheckout(setup) || this.current?.appBuiltCheckout !== setup.appBuiltCheckout) return
      const { appBuiltCheckout: _gone, ...rest } = this.current
      this.current = rest
      this.o.store.save(rest)
    } finally { this.removing = false }
  }
}
