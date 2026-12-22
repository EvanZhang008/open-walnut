/**
 * The gate's facts, made ON the Mac (real/mac/gate-facts.ts): the only thing of an S1 gate that leaves the Mac. The gate's own
 * output (real/mac/gate.sh) is the Mac's whole process list, with the person's other sessions in it (their prompts, task ids, work
 * paths); it stays in a file on the Mac. What clouddev gets is one JSON object of the whitelisted keys below: the verdict, each check
 * by its stable name with pass or fail (at most pids and numbers, never its text), and the numbers the stage, S0 and the driver need.
 *
 * Every key is in one of the exported constants, one per payload level; tests/scripts/mac-judge-on-mac.test.ts fails when a key
 * outside them, or a planted command line, path, title or task id, appears in what is sent back. clouddev reads the payload back
 * with readGateFacts, which refuses a raw gate output (so no one passes one by mistake) and any key outside the whitelist.
 */
import { createHash } from 'node:crypto'
import { heldByRunFreeze, judgeMacGate, parseGate, runnerDeploying, type GateCheck } from './mac-judge.js'
import { gateClockRefusal } from './mac-clock.js'

/** The payload's version: a reader refuses any other. */
export const GATE_FACTS_VERSION = 1
/** The top-level keys of the payload, and nothing else. */
export const GATE_FACTS_KEYS = ['v', 'verdict', 'checks', 'gateSha256', 'uid', 'home', 'nowMs', 'ncpu', 'load1', 'rootExists', 'root', 'ephemeral', 'listenPorts', 'clock', 'runner'] as const
/** The keys of one check. */
export const GATE_CHECK_KEYS = ['name', 'ok', 'kind', 'pids', 'n'] as const
/** The keys of the clock facts gateClockRefusal needs (no zone name: only whether the gate named one). */
export const GATE_CLOCK_KEYS = ['offsetS', 'zoneKnown', 'startsUtc', 'ok'] as const
/** The deploy-queue runner's last line, as booleans only. */
export const GATE_RUNNER_KEYS = ['read', 'deploying', 'heldByRunFreeze'] as const

export interface GateFactsPayload {
  v: typeof GATE_FACTS_VERSION
  verdict: 'go' | 'wait' | 'refuse'
  checks: GateCheck[]
  /**
   * The sha256 of the gate output the facts were made from: the agent checks its own copy of the GO gate ($ROOT/run/gate.txt, its
   * "before") against it, so the before it judges the run by is the gate clouddev judged (mac-watch.ts watchStart).
   */
  gateSha256: string
  uid: number
  /** The account's home on the Mac (`/Users/<name>`): the sandbox profile's denied folders, --freeze-repo, the sheet's paths. */
  home: string
  nowMs: number
  ncpu: number
  load1: number
  rootExists: boolean
  /** The run root the gate was given (/private/tmp/wrb-<run>, or wrb-none at the first S1), or null when not printed. */
  root: string | null
  ephemeral: [number, number] | null
  /** The port numbers the Mac's listeners hold (no pid, no command). */
  listenPorts: number[]
  clock: { offsetS: number | null; zoneKnown: boolean; startsUtc: boolean; ok: boolean }
  runner: { read: boolean; deploying: boolean; heldByRunFreeze: boolean }
}

const finite = (n: number): number => (Number.isFinite(n) ? n : -1)
/** A run id as make-mac-stage.ts makes it (3 random bytes): never a task id, nor a part of one a person would write. */
export const RUN_ID = /^[0-9a-f]{6}$/
/** The placeholder root of the first gate, read before any run has an id. */
export const FIRST_GATE_ROOT = '/private/tmp/wrb-none'
const portOf = (addr: string): number => Number(addr.slice(addr.lastIndexOf(':') + 1))
/** A home the payload may carry: an absolute folder of plain letters (macOS's /Users/<name>), else ''. */
const plainHome = (h: string): string => (/^\/[A-Za-z0-9._/-]{1,200}$/.test(h) && !h.split('/').includes('..') ? h : '')

/**
 * The payload of one gate output (on the Mac). `task`: the plan's task id (its own quiet window); `run`: the run id (its own freeze and
 * root). The root is carried only when it is exactly this run's (/private/tmp/wrb-<run>), or without `run` the first gate's
 * placeholder; any other is null and the gate is refused (check root-is-own).
 */
export function gateFactsOf(raw: string, o: { task?: string; run?: string } = {}): GateFactsPayload {
  const f = parseGate(raw)
  const run = o.run ?? null
  const rootOk = f.root === (run === null ? FIRST_GATE_ROOT : `/private/tmp/wrb-${run}`) && (run === null || RUN_ID.test(run))
  const v = judgeMacGate(f, { ...(o.task ? { quietBy: o.task } : {}), ...(run ? { run } : {}) })
  const checks = v.checks.map((c) => ({ name: c.name, ok: c.ok, kind: c.kind, ...(c.pids?.length ? { pids: c.pids.filter((p) => Number.isInteger(p)) } : {}), ...(c.n !== undefined && Number.isFinite(c.n) ? { n: c.n } : {}) }))
  checks.push({ name: 'root-is-own', ok: rootOk, kind: 'refuse' })
  return {
    v: GATE_FACTS_VERSION, verdict: rootOk ? v.verdict : 'refuse', checks, gateSha256: createHash('sha256').update(raw).digest('hex'),
    uid: finite(f.uid), home: plainHome(f.home), nowMs: finite(f.nowMs), ncpu: finite(f.ncpu), load1: finite(f.load1), rootExists: f.rootExists,
    root: rootOk ? f.root : null, ephemeral: f.ephemeral, listenPorts: [...new Set(f.listeners.map((l) => portOf(l.addr)).filter((p) => Number.isInteger(p) && p > 0))].sort((a, b) => a - b),
    clock: { offsetS: f.tz.offsetS, zoneKnown: f.tz.zone !== null, startsUtc: f.startsUtc, ok: gateClockRefusal(f) === null },
    runner: { read: f.runner !== null && f.runner !== '', deploying: runnerDeploying(f.runner), heldByRunFreeze: heldByRunFreeze(f.runner, run) },
  }
}

/** Every key of a payload that is not in its level's whitelist (empty: it holds only whitelisted keys). */
export function keysOutsideWhitelist(p: unknown): string[] {
  const out: string[] = []
  const at = (o: unknown, allowed: readonly string[], where: string) => {
    if (!o || typeof o !== 'object' || Array.isArray(o)) return
    for (const k of Object.keys(o)) if (!allowed.includes(k)) out.push(`${where}${k}`)
  }
  at(p, GATE_FACTS_KEYS, '')
  const x = (p ?? {}) as Partial<Record<string, unknown>>
  if (Array.isArray(x.checks)) x.checks.forEach((c, i) => at(c, GATE_CHECK_KEYS, `checks[${i}].`))
  at(x.clock, GATE_CLOCK_KEYS, 'clock.')
  at(x.runner, GATE_RUNNER_KEYS, 'runner.')
  return out
}

/**
 * The payload clouddev was given (make-mac-stage.ts --gate, the driver's and S0's --real-gate), or why it is not one. A raw gate
 * output (gate.sh's `@@` parts) is refused by name: it holds the Mac's process list, which never leaves the Mac.
 */
export function readGateFacts(text: string): { facts: GateFactsPayload } | { why: string } {
  if (/^@@ \S+\s*$/m.test(text)) return { why: 'this is gate.sh\'s raw output (the Mac\'s whole process list), which never leaves the Mac: on the Mac run real/mac/gate-facts.ts on it and pass the JSON it prints' }
  let p: unknown
  try { p = JSON.parse(text) } catch { return { why: 'not the JSON real/mac/gate-facts.ts prints' } }
  if (!p || typeof p !== 'object' || Array.isArray(p)) return { why: 'not the JSON object real/mac/gate-facts.ts prints' }
  const extra = keysOutsideWhitelist(p)
  if (extra.length) return { why: `keys outside the gate facts' whitelist: ${extra.slice(0, 5).join(', ')}` }
  const f = p as GateFactsPayload
  const num = (n: unknown) => typeof n === 'number' && Number.isFinite(n)
  const bad = [
    f.v !== GATE_FACTS_VERSION && 'v',
    !['go', 'wait', 'refuse'].includes(f.verdict) && 'verdict',
    !(Array.isArray(f.checks) && f.checks.every((c) => typeof c?.name === 'string' && /^[a-z0-9-]+$/.test(c.name) && typeof c.ok === 'boolean' && ['refuse', 'wait', 'note'].includes(c.kind) && (c.pids === undefined || (Array.isArray(c.pids) && c.pids.every(Number.isInteger))) && (c.n === undefined || num(c.n)))) && 'checks',
    !(typeof f.gateSha256 === 'string' && /^[0-9a-f]{64}$/.test(f.gateSha256)) && 'gateSha256',
    !num(f.uid) && 'uid', !(typeof f.home === 'string' && f.home === plainHome(f.home)) && 'home', !num(f.nowMs) && 'nowMs', !num(f.ncpu) && 'ncpu', !num(f.load1) && 'load1',
    typeof f.rootExists !== 'boolean' && 'rootExists', !(f.root === null || (typeof f.root === 'string' && (f.root === FIRST_GATE_ROOT || (f.root.startsWith('/private/tmp/wrb-') && RUN_ID.test(f.root.slice('/private/tmp/wrb-'.length)))))) && 'root',
    !(f.ephemeral === null || (Array.isArray(f.ephemeral) && f.ephemeral.length === 2 && f.ephemeral.every(Number.isInteger))) && 'ephemeral',
    !(Array.isArray(f.listenPorts) && f.listenPorts.every(Number.isInteger)) && 'listenPorts',
    !(f.clock && (f.clock.offsetS === null || num(f.clock.offsetS)) && typeof f.clock.zoneKnown === 'boolean' && typeof f.clock.startsUtc === 'boolean' && typeof f.clock.ok === 'boolean') && 'clock',
    !(f.runner && typeof f.runner.read === 'boolean' && typeof f.runner.deploying === 'boolean' && typeof f.runner.heldByRunFreeze === 'boolean') && 'runner',
  ].filter((x): x is string => !!x)
  if (bad.length) return { why: `the gate facts' ${bad.join(', ')} ${bad.length === 1 ? 'is' : 'are'} missing or not of their kind` }
  return { facts: f }
}

/** Why the gate's clock cannot be the "before" of a run (gateClockRefusal, judged on the Mac), or null. */
export function factsClockRefusal(f: GateFactsPayload): string | null {
  if (f.clock.ok) return null
  if (!f.clock.zoneKnown) return f.clock.offsetS === null
    ? 'the gate printed no time zone of the Mac (gate.sh too old: regenerate the stage and run the gate again): its process starts are the Mac\'s local wall time, the agent\'s are UTC, so every long-running process would look gone and back'
    : 'the gate printed the Mac\'s offset but no zone (/etc/localtime names none it can read): an offset is the gate\'s own moment\'s, an hour off for a process started in the other season; regenerate the stage and run the gate again'
  return 'the gate\'s shell offset is not its zone\'s at the gate\'s moment, or could not be checked (check clock-utc, judged on the Mac): ps\'s start times follow the gate shell\'s TZ; run the gate again'
}

/** The failed checks of one kind, by name with their pids or count: what clouddev says of a gate (never the Mac's text). */
export function describeChecks(f: Pick<GateFactsPayload, 'checks'>, kind: GateCheck['kind']): string[] {
  return f.checks.filter((c) => c.kind === kind && (kind === 'note' || !c.ok)).map((c) => `${c.name}${c.pids?.length ? ` (pid ${c.pids.join(', ')})` : c.n !== undefined && kind !== 'note' ? ` (${c.n})` : ''}`)
}
