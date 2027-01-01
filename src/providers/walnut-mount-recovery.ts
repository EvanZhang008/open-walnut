/**
 * Brings a running session's Walnut tools back while its turn runs, and tells when they do not come.
 *
 * Claude Code gives an MCP server 60 s to answer at a start, then marks it failed and never tries it
 * again by itself. 2026-12-31: two sessions resumed on an overloaded machine passed that limit, and
 * their first turns ran 36 min with none of the Walnut tools, while the same server connected in
 * 0.5 s when the next turn's mount asked for it. Only a turn that had lost the tools of the turn
 * before it was mended (mount-watch.ts judgeTurnTools); a first turn was not, nor one whose init said
 * `pending` and whose server failed a moment later. So every turn that starts without the tools is
 * followed here: the server is restarted at once when it failed, looked at again when it may still
 * be starting, and tried again until the tools are there. Claude Code 2.1.356 gives a turn that is
 * running the tools of a server restarted within it (tried on the real CLI).
 *
 * The alarm is for what does not come back: `gaveUp` is called once, after TELL_AFTER tries that did
 * not work, or when the process ended after at least one that did not (a user's own stop before that
 * says nothing).
 */
import { setAwakeTimeout, type AwakeTimer } from '../lib/awake-deadline.js'

/** What Claude Code says of the walnut server now (mount-watch.ts walnutMountStatus). */
export interface MountState { status: string; tools?: number }

export interface MountRecoveryDeps {
  /** The process is still this session's. */
  same(pid: number): boolean
  /** Claude Code's own word on the server now; null when it did not answer. */
  state(pid: number): Promise<MountState | null>
  /** One try: the server of this process is started again. Never throws. */
  restart(pid: number, tries: number): Promise<void>
  /** Background agents that may be calling a server that is connected (its restart would cut their calls). */
  callersRunning(): boolean
  /** Its server is failed (never its first word): the record says so, so the next turn's mount asks too. */
  failed(pid: number, state: MountState): void
  /** The tools are there. `tries`: how many restarts it took (0: they came by themselves). */
  back(pid: number, info: { tries: number; ms: number }): void
  /** Refused, turned off or not there: nothing to mend. */
  refused(pid: number, status: string): void
  /** They did not come back; once per run. `status` is the last one seen. */
  gaveUp(pid: number, info: { status: string; tries: number; ms: number; ended: boolean }): void
}

interface Run { pid: number; startedAt: number; tries: number; failedTries: number; asks: number; told: boolean; failedAs: string | null; timer: AwakeTimer | null; wake: (() => void) | null }

const has = (s: MountState): boolean => s.status === 'connected' && s.tools !== 0
/** Refused or turned off on purpose: no fault, and a restart changes nothing. */
const REFUSED = new Set(['disabled', 'blocked', 'absent'])

export class WalnutMountRecovery {
  /** How long a server that may still be starting is left alone: past Claude Code's own 60 s limit. */
  static LOOK_MS = 75_000
  /** The waits before the second, third, ... try; the last one repeats. */
  static WAITS_MS = [30_000, 60_000, 300_000]
  /** A server still starting, or a CLI that did not answer, is asked again after this. */
  static AGAIN_MS = 15_000
  /** Tries that did not work before someone is told. */
  static TELL_AFTER = 3
  /** Tries of one run; the next turn that starts without the tools begins a new one. */
  static MAX_TRIES = 12
  /** Looks of one run with no try in them (a CLI that never answers, a server always starting). */
  static MAX_ASKS = 40

  private run: Run | null = null

  constructor(private readonly deps: MountRecoveryDeps) {}

  /** A turn started without the tools (or a process attached with none). One run at a time; a failed server cuts a wait short. */
  begin(pid: number, state: MountState): void {
    if (has(state)) return
    if (REFUSED.has(state.status)) { this.end(); this.deps.refused(pid, state.status); return }
    const failed = state.status !== 'pending' && state.status !== 'connected'
    const on = this.run
    if (on?.pid === pid) {
      if (failed && on.tries === 0) { on.failedAs = state.status; on.wake?.() }
      return
    }
    this.end()
    const run: Run = { pid, startedAt: Date.now(), tries: 0, failedTries: 0, asks: 0, told: false, failedAs: failed ? state.status : null, timer: null, wake: null }
    this.run = run
    void this.follow(run, failed ? 0 : WalnutMountRecovery.LOOK_MS).catch(() => {}).finally(() => { if (this.run === run) this.run = null })
  }

  /** A turn of this process started with the tools. */
  arrived(pid: number): void {
    const run = this.run
    if (!run || run.pid !== pid) return
    this.end()
    this.deps.back(pid, { tries: run.tries, ms: Date.now() - run.startedAt })
  }

  /** The process ended (or another took its place): a run that saw the server failed says it never came. */
  ended(): void {
    const run = this.run
    if (!run) return
    this.end()
    this.tell(run, true)
  }

  /** This runner lets go of a process that runs on: nothing is known of its tools, so nothing is said. */
  stop(): void { this.end() }

  get active(): boolean { return this.run !== null }

  private end(): void {
    const run = this.run
    this.run = null
    run?.timer?.clear()
    run?.wake?.()
  }

  private tell(run: Run, ended: boolean): void {
    if (run.told || !run.failedAs || run.failedTries === 0) return
    run.told = true
    this.deps.gaveUp(run.pid, { status: run.failedAs, tries: run.tries, ms: Date.now() - run.startedAt, ended })
  }

  private wait(run: Run, ms: number): Promise<void> {
    if (ms <= 0) return Promise.resolve()
    return new Promise((resolve) => {
      const done = () => { run.timer?.clear(); run.timer = null; run.wake = null; resolve() }
      run.wake = done
      run.timer = setAwakeTimeout(done, ms).unref()
    })
  }

  private async follow(run: Run, first: number): Promise<void> {
    const C = WalnutMountRecovery
    let wait = first
    // What the turn's own init said is the first look: a failed server is restarted with no ask before it.
    let known: MountState | null = run.failedAs ? { status: run.failedAs } : null
    while (run.tries < C.MAX_TRIES && run.asks < C.MAX_ASKS) {
      await this.wait(run, wait)
      if (this.run !== run) return
      if (!this.deps.same(run.pid)) { this.run = null; this.tell(run, true); return }
      const now = known ?? await this.deps.state(run.pid)
      known = null
      if (this.run !== run) return
      if (now && has(now)) { this.run = null; this.deps.back(run.pid, { tries: run.tries, ms: Date.now() - run.startedAt }); return }
      if (now && REFUSED.has(now.status)) { this.deps.refused(run.pid, now.status); return }
      if (!now || now.status === 'pending') { run.asks++; wait = C.AGAIN_MS; continue }
      // A connected server whose list is empty may be answering a background agent: not cut.
      if (now.status === 'connected' && this.deps.callersRunning()) { run.asks++; wait = C.AGAIN_MS; continue }
      run.failedAs = now.status === 'connected' ? 'no_tools' : now.status
      this.deps.failed(run.pid, now)
      // The try before this look did not work, if its own look could not say.
      run.failedTries = run.tries
      if (run.failedTries >= C.TELL_AFTER) this.tell(run, false)
      run.tries++
      await this.deps.restart(run.pid, run.tries)
      // Looked at right after: a restart that worked is over at once, and one that did not waits its turn.
      if (this.run !== run) return
      const after = await this.deps.state(run.pid)
      if (this.run !== run) return
      if (after && has(after)) { this.run = null; this.deps.back(run.pid, { tries: run.tries, ms: Date.now() - run.startedAt }); return }
      if (after && after.status !== 'pending') {
        run.failedTries = run.tries
        if (run.failedTries >= C.TELL_AFTER) this.tell(run, false)
      }
      wait = C.WAITS_MS[Math.min(run.tries, C.WAITS_MS.length) - 1]!
    }
    if (this.run === run) this.tell(run, false)
  }
}
