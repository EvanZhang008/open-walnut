/**
 * A step answers before Walnut stops waiting for it, and says where its time went (2026-12-16:
 * five steps on one heavy site came back as "The browser did not answer within 30 s", with
 * nothing to say what the extension was doing; the server's log showed the answers arriving a
 * second after it had given up). Walnut sends each command the time it has left (`ms`,
 * hub.ts); the step's clock (StepClock) notes each part of the step as it starts, and at
 * `ms - earlyMs(ms)` the step answers itself, naming the part it was in and how long each took
 * (`browser_timeout` while it acts in the page, `page_not_ready` before it: it was not done):
 *   - `turn`: waiting for the tab's step before it (or that step's replay picture);
 *   - `wake`, `prepare`: making a covered tab run, setting up the step;
 *   - `act`: the step itself, and what it waited on there (`page_load`).
 * A step still waiting for its turn then never runs late (`gaveUp`); one already acting may
 * still finish, and the answer says so.
 *
 * A leaf module (agent-shared.ts's page-load wait notes here), so it builds the answer's parts,
 * and agent.ts makes the error of them.
 */
import { turnHolder } from './tab-turn'

/** How long before Walnut's wait runs out the step answers itself (its post must still arrive): a tenth of it, 0.5 to 2.5 s. */
export const ANSWER_EARLY_MS = 2500
export const earlyMs = (ms: number): number => Math.min(ANSWER_EARLY_MS, Math.max(500, ms * 0.1))

export interface StepClock {
  started: number
  phase: string
  since: number
  /** What the step waits on inside its phase (a page load), and since when. */
  waiting?: { what: string; since: number }
  /** Milliseconds spent in each part that ended. */
  spent: Record<string, number>
  /** The step answered that it ran out of time: one not started yet never runs. */
  gaveUp: boolean
  /** Milliseconds of each part of the set-up (prepare: holder, bring_up, passkeys, popups), once it ended. */
  parts?: Record<string, number>
  /** When each part still running began: an answer out of time names it with its time so far. */
  partsRunning?: Record<string, number>
}

/** The clock of the step running in each tab now (a page load notes what it waits on there). */
const clocks = new Map<number, StepClock>()

/** A step's clock from the moment it reached the extension (its first part: waiting for its turn). */
export function startClock(now = Date.now()): StepClock {
  return { started: now, phase: 'turn', since: now, spent: {}, gaveUp: false }
}

/** Each running command's clock, by its id: a step with no tab yet (open) binds it to the tab it makes. */
const byCommand = new Map<string, StepClock>()
export const clockOf = (id: string): StepClock | undefined => byCommand.get(id)
export function trackClock(id: string, clk: StepClock): () => void {
  byCommand.set(id, clk)
  return () => { if (byCommand.get(id) === clk) byCommand.delete(id) }
}

/** The step has the tab's turn now: what the tab waits on (a page load) is this step's. */
export function bindClock(tab: unknown, clk: StepClock | undefined): void {
  if (typeof tab === 'number' && clk) clocks.set(tab, clk)
}

export function enter(clk: StepClock, phase: string, now = Date.now()): void {
  clk.spent[clk.phase] = (clk.spent[clk.phase] ?? 0) + (now - clk.since)
  clk.phase = phase
  clk.since = now
  clk.waiting = undefined
}

export function endClock(tab: unknown, clk: StepClock): void {
  if (typeof tab === 'number' && clocks.get(tab) === clk) clocks.delete(tab)
  for (const [t, c] of clocks) if (c === clk) clocks.delete(t)
}

/** `p`, its time noted as the set-up part `part` of the step once it ends (an answer out of time names them). */
export function timePart<T>(clk: StepClock | undefined, part: string, p: Promise<T>, now = Date.now): Promise<T> {
  if (!clk) return p
  const from = now()
  ;(clk.partsRunning ??= {})[part] = from
  return p.finally(() => {
    if (clk.partsRunning) delete clk.partsRunning[part]
    ;(clk.parts ??= {})[part] = Math.round(now() - from)
  })
}

/** The step in this tab waits on `what` (a page load) until the returned call. */
export function noteWait(tab: number, what: string, now = Date.now()): () => void {
  const clk = clocks.get(tab)
  if (!clk) return () => undefined
  const w = { what, since: now }
  clk.waiting = w
  return () => { if (clk.waiting === w) clk.waiting = undefined }
}

const PHASE_WORDS: Record<string, string> = {
  turn: 'waiting for the tab\'s step before it to end',
  wake: 'making the covered tab run',
  prepare: 'setting the step up in the tab',
  act: 'doing the step in the page',
}
const WAIT_WORDS: Record<string, string> = { page_load: 'for the page to finish loading' }
const HOLDER_WORDS: Record<string, string> = { replay: 'the replay picture of the step before' }

/** The answer of a step out of time: where it was, and each part's time (an AgentError's message, code and extra). */
export function slowAnswer(clk: StepClock, holder: string | undefined, now = Date.now()): { message: string; code: 'browser_timeout' | 'page_not_ready'; extra: Record<string, unknown> } {
  const spent = { ...clk.spent, [clk.phase]: (clk.spent[clk.phase] ?? 0) + (now - clk.since) }
  const total = Math.round((now - clk.started) / 1000)
  const where = clk.phase === 'turn' && holder ? `waiting for ${HOLDER_WORDS[holder] ?? `the tab's step before it (${holder})`} to end`
    : PHASE_WORDS[clk.phase] ?? clk.phase
  const on = clk.waiting ? `, waiting ${WAIT_WORDS[clk.waiting.what] ?? `on ${clk.waiting.what}`} for ${Math.round((now - clk.waiting.since) / 1000)} s` : ''
  // Only a step in the page may have acted: one before it never will (run() checks gaveUp before act).
  const acting = clk.phase === 'act'
  const after = acting ? 'It may still finish: snapshot before you try again.' : 'It was not done: call it again.'
  return {
    message: `The step ran out of time after ${total} s, ${where}${on}. ${after}`,
    code: acting ? 'browser_timeout' : 'page_not_ready',
    extra: {
      phase: clk.phase,
      ...(clk.phase === 'turn' && holder ? { held_by: holder } : {}),
      ...(clk.waiting ? { waiting: clk.waiting.what } : {}),
      ms: Object.fromEntries(Object.entries(spent).map(([k, v]) => [k, Math.round(v)])),
      ...(clk.parts || clk.partsRunning ? { parts: { ...clk.parts, ...Object.fromEntries(Object.entries(clk.partsRunning ?? {}).map(([k, from]) => [k, Math.round(now - from)])) } } : {}),
    },
  }
}

type Answer = ReturnType<typeof slowAnswer>

/**
 * The step's answer, or, when Walnut's wait for it (`ms`) is about to run out, the error `fail`
 * makes of an answer that says where the step's time went; an older Walnut sends no `ms`: the
 * step's own answer, however long.
 */
export function inTime<T>(work: Promise<T>, ms: number | undefined, clk: StepClock, tab: number | undefined, fail: (a: Answer) => Error): Promise<T> {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return work
  let timer: ReturnType<typeof setTimeout> | undefined
  const out = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      clk.gaveUp = true
      reject(fail(slowAnswer(clk, tab === undefined ? undefined : turnHolder(tab))))
    // From the moment the command reached the extension (clk.started), not from this call.
    }, Math.max(0, ms - earlyMs(ms) - (Date.now() - clk.started)))
  })
  return Promise.race([work, out]).finally(() => clearTimeout(timer))
}

export function _resetClocksForTesting(): void { clocks.clear(); byCommand.clear() }
