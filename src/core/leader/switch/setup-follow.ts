/**
 * A setup saved from Settings (setup-run.ts), after the restart that loaded the permission: the witnesses set up and
 * followed until each is (a host's witness may join only once this server first leads), and the setup undone while no
 * witness was made (docs/reference/leader-switch-hosts.md, "Setup", steps 5 and 7).
 */
import { homeWritesStopped } from '../../../lib/leader-clocks.js'
import { readSetupRecord, removeSetupRecord, writeSetupRecord, type SetupRecord } from './setup-record.js'

export interface InitDeps {
  home: string
  now(): number
  /** The permission runs here (not a trial): its state. */
  permitState(): string | null
  init(): Promise<{ ok: boolean; results?: Array<{ witness: string; ok: boolean; made?: boolean; joined?: boolean; error?: string }>; why?: string }>
  log?(level: 'info' | 'warn', msg: string, data?: Record<string, unknown>): void
}

/** Between tries while a witness is not set up yet: each minute at first, then every five. */
export const INIT_RETRY_MS = 60_000
export const INIT_FAST_TRIES = 10
export const INIT_SLOW_MS = 5 * 60_000
/**
 * Once this server led, the tries it takes in all. Before it ever led it never stops: it then waits for the permission
 * with outward sends and routines held, and a witness that answers again (a host that dials in) is what ends that.
 */
export const INIT_TRIES = 30

/** The follow as the page tells it: `waiting` for its next try at `nextAt`, `stopped` after its last one. */
export interface SetupFollowState { state: 'off' | 'running' | 'waiting' | 'stopped'; tries: number; nextAt: number | null; stoppedAt: number | null }

let initRun: Promise<SetupRecord | null> | null = null
type Follow = { timer: ReturnType<typeof setTimeout> | null; tries: number; stopped: boolean; led: boolean; nextAt: number | null; stoppedAt: number | null }
let follow: Follow | null = null
let lastStoppedAt: number | null = null

/** The witnesses' setup runs now. */
export function setupInitRunning(): boolean { return initRun !== null }

export function setupFollowState(): SetupFollowState {
  if (initRun) return { state: 'running', tries: follow?.tries ?? 0, nextAt: null, stoppedAt: null }
  if (follow?.nextAt) return { state: 'waiting', tries: follow.tries, nextAt: follow.nextAt, stoppedAt: null }
  if (lastStoppedAt !== null) return { state: 'stopped', tries: INIT_TRIES, nextAt: null, stoppedAt: lastStoppedAt }
  return { state: 'off', tries: follow?.tries ?? 0, nextAt: null, stoppedAt: null }
}

/** Set the witnesses up once and write the outcome to the setup's record (a run under way is shared). */
export function runSetupInit(d: InitDeps): Promise<SetupRecord | null> {
  if (initRun) return initRun
  const run = (async () => {
    const rec = readSetupRecord(d.home)
    if (!rec || !d.permitState()) return rec
    type InitAnswer = Awaited<ReturnType<InitDeps['init']>>
    const r: InitAnswer = await d.init().catch((err: unknown): InitAnswer => ({ ok: false, why: err instanceof Error ? err.message : String(err) }))
    // An undo while this ran took the record away: it is not written back.
    if (!readSetupRecord(d.home)) return null
    const next: SetupRecord = { ...rec, init: { at: d.now(), ok: r.ok, results: r.results ?? [], ...(r.why ? { why: r.why } : {}) } }
    writeSetupRecord(d.home, next)
    d.log?.(r.ok ? 'info' : 'warn', 'leader setup: witnesses set up', { ok: r.ok, results: (r.results ?? []).map((x) => `${x.witness}:${x.ok ? 'ok' : x.error ?? 'no'}`), ...(r.why ? { why: r.why } : {}) })
    return next
  })()
  // Cleared once it settles, after it was kept here (a run that ends at once must not stay the shared one).
  initRun = run
  const clear = () => { if (initRun === run) initRun = null }
  run.then(clear, clear)
  return run
}

/** The wait before try `tries + 1`. */
export function nextTryInMs(tries: number): number {
  return tries < INIT_FAST_TRIES ? INIT_RETRY_MS : INIT_SLOW_MS
}

/**
 * At boot with the permission loaded: a setup saved from Settings whose witnesses are not all set up yet gets them set
 * up now, then again while one is missing (nextTryInMs). Nothing happens with no record, or with a record whose
 * witnesses are all set up.
 */
export function followSetupAtBoot(d: InitDeps, firstDelayMs = 3_000): void {
  stopSetupFollow()
  lastStoppedAt = null
  const rec = readSetupRecord(d.home)
  if (!rec || rec.init?.ok) return
  const f: Follow = { timer: null, tries: 0, stopped: false, led: false, nextAt: null, stoppedAt: null }
  follow = f
  const tick = async () => {
    f.timer = null
    f.nextAt = null
    // A switch stop began: the setup's record is leader data, written no more here.
    if (f.stopped || homeWritesStopped()) return
    f.tries++
    const r = await runSetupInit(d)
    if (d.permitState() === 'leading') f.led = true
    if (f.stopped || !r || r.init?.ok) return
    if (f.led && f.tries >= INIT_TRIES) { lastStoppedAt = d.now(); d.log?.('warn', 'leader setup: stopped trying to set the witnesses up', { tries: f.tries }); return }
    const wait = nextTryInMs(f.tries)
    f.nextAt = d.now() + wait
    f.timer = setTimeout(() => void tick(), wait)
    f.timer.unref?.()
  }
  f.nextAt = d.now() + firstDelayMs
  f.timer = setTimeout(() => void tick(), firstDelayMs)
  f.timer.unref?.()
}

/** A Retry after the follow stopped trying: it follows again from its first wait. */
export function resumeSetupFollow(d: InitDeps): void {
  if (setupFollowState().state === 'stopped') followSetupAtBoot(d, INIT_RETRY_MS)
}

export function stopSetupFollow(): void {
  if (!follow) return
  follow.stopped = true
  if (follow.timer) clearTimeout(follow.timer)
  follow = null
}

// ---- undo ---------------------------------------------------------------------------------------------------------

export interface UndoDeps {
  home: string
  /** The permission runs here, and leads now. */
  leads(): boolean
  /** Remove `standby` and `leader_switch` from config.yaml (under its lock), tell the windows, and let the copy stop. */
  removeSections(): Promise<void>
}

export class UndoRefused extends Error {
  constructor(readonly code: string, message: string) { super(message); this.name = 'UndoRefused' }
}

/**
 * Undo a setup saved here while none of its witnesses was set up: both sections and the record go, and Walnut is as
 * before the save once it restarts (a permission loaded at the restart runs until the next one). A witness set up
 * already keeps a record of this Walnut; undoing then would leave it behind, and a next setup would be refused on it.
 * What the first copy sent stays in the host's standby folder.
 */
export async function undoSetup(d: UndoDeps): Promise<SetupRecord> {
  const rec = readSetupRecord(d.home)
  if (!rec) throw new UndoRefused('no_setup', 'No setup saved from Settings is recorded here.')
  if (initRun) throw new UndoRefused('setup_running', 'The witnesses are being set up now: wait for that to end.')
  const made = (rec.init?.results ?? []).filter((r) => r.ok).map((r) => rec.witnesses.find((w) => w.id === r.witness)?.at ?? r.witness)
  if (made.length || d.leads()) {
    throw new UndoRefused('witnesses_set_up', `${made.length ? `A witness is set up already (${made.join(', ')})` : 'This Walnut leads on its witnesses now'}: undoing here would leave its record behind.`)
  }
  stopSetupFollow()
  await d.removeSections()
  removeSetupRecord(d.home)
  return rec
}
