/**
 * What a dialed-in agent (machine-agent.ts `--dial`: the Mac, and the fake Mac that stands in for it) answers. Private data of the Mac's
 * account must not reach the driver host. So every operation is in one class here, and a test (tests/scripts/mac-judge-on-mac.test.ts)
 * fails when a new operation is in none:
 *
 *   machine-ops.ts WRITES   its places must be inside the root already (placesOutside), and what it answers is of those places
 *   DIAL_READS              it reads a place it is given: refused unless that place is inside the root
 *   DIAL_PIDS               it answers about one pid: refused unless that pid is a process of the run (recorded, or under the root)
 *   DIAL_PLAIN              it answers no file or process of the account outside the run (each with why); its answer may be cut
 *                           to a whitelist (dialAnswer: listenersUnder answers pid and addr, no command)
 *
 * The Mac's whole process list is judged on the Mac by the watch (mac-watch.ts); there is no operation that returns it. The files of
 * the root's run/ folder hold it (the gate, the watch's full lines, the agent's own output): no operation reads, moves or replaces
 * anything there, by any spelling of the path (RUN_DIR, placeRefusal).
 *
 * An error is one code of MAC_ERROR_CODES (mac-codes.ts), never its text: the text goes to AGENT_ERRORS in run/, on the Mac (dialReply).
 */
import fs from 'node:fs'
import path from 'node:path'
import { WRITES, type OpName } from './machine-ops.js'
import { AGENT_ERRORS, CodedError, errorCodeOf, errorText, type MacErrorCode } from './mac-codes.js'
import { watchAnswerProblems } from './mac-watch.js'

export { AGENT_ERRORS }

/** The folder of the root whose files stay on the Mac (gate.txt, procs-*.txt, dialogs.txt, agent.out, selftest.out, AGENT_ERRORS, the plan). */
export const RUN_DIR = 'run'
/** The operations that may be given the root itself: they answer about processes, not files. Every other one would reach run/ below it. */
const ROOT_ITSELF: ReadonlySet<string> = new Set(['listenersUnder', 'processesIn'])
/** The git the driver runs on the Mac: these subcommands only (`git diff --no-index`, `git show`, `git config` read other files). */
export const DIAL_GIT = ['status', 'ls-files'] as const

/** The read operations, and which of their arguments name a place (an index, `<index>.<key>`, or `<index>[]`: every item of an array). */
export const DIAL_READS: Partial<Record<OpName, string[]>> = {
  text: ['0'], exists: ['0'], ls: ['0'], mode: ['0'], size: ['0'], treeBytes: ['0'], sha256: ['0'],
  readMayAct: ['0'], readMarker: ['0'], instanceIdAt: ['0'], formerLeaderHosts: ['0'], readSwitchState: ['0'], readSwitchOutcome: ['0'],
  readTargetState: ['0'], targetJobRunning: ['0'], readTakeovers: ['0'], readSettledTail: ['0'], readTakeoverTail: ['0'], snapshotHome: ['0'],
  standbyStatus: ['0'], batchUnderWay: ['0'], committedBatches: ['0'], serverLog: ['0'], daemonShapes: ['0'], daemonPort: ['0'], cliPidOf: ['0'],
  transcriptHas: ['0'], relay: ['0'], relayMachine: ['0'], listenersUnder: ['0'], cronFires: ['0'], mockRuns: ['0'], taskSessionIds: ['0'],
  // Its paths of the old machine are only words it looks for in the new home (home-paths.ts), never read: the new home is.
  oldPathsLeft: ['0.toHome'],
  processesIn: ['0[]'],
  side: ['0.home', '0.standbyDir'],
}

/** The operations that answer about one pid (its argument index): only a process of the run. */
export const DIAL_PIDS: Partial<Record<OpName, number>> = { envOfPid: 0, procInfo: 0 }

/** The other operations, and why none answers a file or a process of the account outside the run. */
export const DIAL_PLAIN: Partial<Record<OpName, string>> = {
  alive: 'a boolean', listenerPid: 'a pid number', now: 'a clock reading', ping: 'a clock reading', wallEdge: 'a clock reading',
  runtime: 'the agent\'s own bun and checkout, in the root',
  addresses: 'the Mac\'s own interface addresses (network facts, no file or process): the NAT check from the driver host dials them (nat.txt)',
  tunnel: 'ok, or a code (ssh\'s own error text stays in AGENT_ERRORS)',
  http: 'a request only to a port a process of the run listens on (machine-ops.ts rehearsalListens): B\'s own server',
  probeIsolation: 'connect results to the given ports and the run listeners\' addresses',
  connects: 'one connect result',
  watchStart: 'the whitelisted production watch (mac-watch.ts WATCH_ANSWER_KEYS)', watchSample: 'the whitelisted production watch (mac-watch.ts)',
  dialogWatch: 'pid and a fixed kind per new dialog program (mac-watch.ts DIALOG_KEYS)',
  stopPid: 'whether a process of the run was alive (stillOurs)', signal: 'true, for a process an operation here started',
  startWatch: 'its handle, pid and log (in the root)', setSetupWitnessWalnut: 'nothing', keptLog: 'a kept process\'s own log (in the root)',
  stopKept: 'nothing', stopAllKept: 'nothing', startLauncher: 'its handle, port and pid', serveLauncher: 'the launcher\'s own answer, its error a code', launcherEntries: 'the launcher\'s own starts',
}

/** Where `p` is once every symlink of it is followed, its missing end kept as it is written; null when a link of it leads nowhere. */
function realPlace(p: string): string | null {
  let at = path.resolve(p)
  let rest = ''
  for (;;) {
    try { return path.join(fs.realpathSync(at), rest) } catch { /* not there: its folder */ }
    if (fs.lstatSync(at, { throwIfNoEntry: false })?.isSymbolicLink()) return null
    const up = path.dirname(at)
    if (up === at) return null
    rest = path.join(path.basename(at), rest)
    at = up
  }
}
const under = (p: string, r: string): boolean => p === r || p.startsWith(`${r}${path.sep}`)

/** Why a place may not be touched by operation `name` (null: it may): it must be inside the root, and not run/ nor a folder that holds run/. */
function placeRefusal(name: string, p: unknown, root: string): string | null {
  if (typeof p !== 'string' || !p) return typeof p
  const real = realPlace(p)
  const r = realPlace(root)
  if (real === null || r === null || !under(real, r) || !under(path.resolve(p), path.resolve(root))) return p
  if (real === r) return ROOT_ITSELF.has(name) ? null : `${p} (the root itself holds ${RUN_DIR}/)`
  // Without regard to case: the Mac's disk opens RUN/Gate.txt as run/gate.txt.
  return under(real.toLowerCase(), path.join(r, RUN_DIR).toLowerCase()) ? `${p} (${RUN_DIR}/ stays on the Mac)` : null
}

/** Every place operation `name` names (`at`: DIAL_READS or WRITES) that it may not touch. */
function placesRefused(name: string, at: ReadonlyArray<string | number>, args: unknown[], root: string): string[] {
  const out: string[] = []
  for (const a0 of at) {
    const a = String(a0)
    const list = a.endsWith('[]')
    const [i, key] = (list ? a.slice(0, -2) : a).split('.') as [string, string | undefined]
    const arg = args[Number(i)]
    const v = key ? (arg && typeof arg === 'object' ? (arg as Record<string, unknown>)[key] : undefined) : arg
    if (v === undefined || v === null) continue
    for (const p of list ? (Array.isArray(v) ? v : [v]) : [v]) { const why = placeRefusal(name, p, root); if (why) out.push(`${name} ${key ?? `argument ${i}`}: ${why}`) }
  }
  return out
}

/** Every place a read operation names that it may not read (none: it may run). */
export function readsOutside(name: string, args: unknown[], root: string): string[] {
  const at = DIAL_READS[name as OpName]
  return at ? placesRefused(name, at, args, root) : []
}

const STEP_UP = /(^|[/=,:])\.\.(\/|$)/
/**
 * Why a word given to git or walnut names a file outside the root (null: it names none): an absolute path anywhere in it (`-C/x`,
 * `--file=/x`, `a:/x`), `~`, a `..` step, a file: URL. Any other URL is an address, no file.
 */
function wordRefusal(name: string, word: unknown, root: string): string | null {
  if (typeof word !== 'string') return typeof word
  if (/file:/i.test(word) || STEP_UP.test(word) || /(^|[=,:])~/.test(word)) return word
  const w = word.replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s,]*/gi, '')
  for (const m of w.matchAll(/(?:^-[A-Za-z]+|^|[^A-Za-z0-9._/-])(\/[^\s,:'"]*)/g)) { const why = placeRefusal(name, m[1], root); if (why) return why }
  return null
}

function commandRefusal(name: string, args: unknown[], root: string): string | null {
  const words = args[1]
  if (!Array.isArray(words)) return `${name}: no argument list`
  if (name === 'git') {
    const sub = words.find((w) => w !== '--no-optional-locks')
    if (!(DIAL_GIT as readonly unknown[]).includes(sub)) return `git ${String(sub)}: only ${DIAL_GIT.join(', ')}`
  }
  const bad = words.map((w) => wordRefusal(name, w, root)).filter((x) => x !== null)
  return bad.length ? `${name} names ${bad.join(', ')}` : null
}

export interface DialRefusal { code: MacErrorCode; text: string }
/**
 * Why a dialed-in agent refuses this operation (null: it runs): the code it answers, and the text it keeps. `ofRun(pid)`: whether a pid
 * is a process of the run. An operation in no class is refused too: a new one answers nothing until it is put in one.
 */
export function dialRefusal(name: string, args: unknown[], root: string, ofRun: (pid: number) => boolean): DialRefusal | null {
  const op = name as OpName
  const own = <T>(o: Partial<Record<OpName, T>>): T | undefined => (Object.hasOwn(o, op) ? o[op] : undefined)
  const at = own<ReadonlyArray<string | number>>(DIAL_READS) ?? own<ReadonlyArray<string | number>>(WRITES)
  if (at) {
    const out = placesRefused(name, at, args, root)
    if (out.length) return { code: 'refused-outside-root', text: `not a place of the run (${root}): ${out.join('; ')}` }
    // A read's other words join its place (readTargetState's id, transcriptHas' session): none may step up out of it.
    if (own(DIAL_READS) && args.some((a) => typeof a === 'string' && STEP_UP.test(a))) return { code: 'refused-outside-root', text: `${name}: an argument steps up (..)` }
    const cmd = name === 'git' || name === 'cli' ? commandRefusal(name, args, root) : null
    return cmd ? { code: 'refused-arguments', text: cmd } : null
  }
  const pidAt = own(DIAL_PIDS)
  if (pidAt !== undefined) { const pid = args[pidAt]; return typeof pid === 'number' && ofRun(pid) ? null : { code: 'refused-pid', text: `pid ${String(pid)} is no process of the run` } }
  return own(DIAL_PLAIN) ? null : { code: 'refused-unclassified', text: `${name} is in no class of agent-dial-policy.ts (a dialed-in agent answers nothing outside the run)` }
}

/** A connect's result (isolation.ts DialResult), an error in it by its code. */
const dialResult = (r: string): string => (r.startsWith('error ') ? `error ${errorCodeOf({ code: r.slice('error '.length) })}` : r)

/**
 * The answer of an operation as a dialed-in agent sends it: listenersUnder's processes by pid and address only (no command), the watch's
 * three answers only when they hold nothing outside their whitelist, and an error's text inside an answer as its code (`note` keeps the text).
 */
export function dialAnswer(name: string, value: unknown, note: (text: string) => void = () => {}): unknown {
  if (name === 'listenersUnder' && Array.isArray(value)) return value.map((l: { pid: number; addr: string }) => ({ pid: l.pid, addr: l.addr }))
  if (name === 'watchStart' || name === 'watchSample' || name === 'dialogWatch') {
    const bad = watchAnswerProblems(name, value)
    if (bad.length) throw new CodedError('not-whitelisted', `${name}: ${bad.join(', ')}`)
    return value
  }
  if ((name === 'tunnel' || name === 'serveLauncher') && value && typeof value === 'object') {
    const v = value as { ok: boolean; why: string }
    if (v.why) note(v.why)
    return { ...v, why: v.ok || !v.why ? '' : name === 'tunnel' ? 'ssh-failed' : 'op-failed' satisfies MacErrorCode }
  }
  // Status 0 is relay's own word for a request that failed; any other status is the answer of the run's own server.
  if (name === 'relay' && value && typeof value === 'object' && (value as { status?: unknown }).status === 0) {
    const why = (value as { json?: { why?: unknown } }).json?.why
    if (typeof why === 'string') note(why)
    return { status: 0, json: { why: 'relay-failed' satisfies MacErrorCode } }
  }
  if (name === 'connects' && typeof value === 'string') return dialResult(value)
  if (name === 'probeIsolation' && value && typeof value === 'object' && Array.isArray((value as { inconclusive?: unknown }).inconclusive)) {
    return { ...value, inconclusive: (value as { inconclusive: string[] }).inconclusive.map((x) => x.replace(/\((error .*)\)$/s, (_m, r: string) => `(${dialResult(r)})`)) }
  }
  return value
}

export interface DialReplyDeps {
  root: string
  ofRun: (pid: number) => boolean
  run: (op: string, args: unknown[]) => Promise<unknown>
  /** Keep an error's full text on the Mac (AGENT_ERRORS). */
  keep: (text: string) => void
}
export type AgentReply = { id: number; ok: true; value: unknown } | { id: number; ok: false; error: string }

/**
 * One request line, answered as a dialed-in agent answers it. Everything is inside the try, the refusal check too (it may run lsof or ps,
 * which may throw): an error never ends the agent, and never leaves the Mac but as its code. An unreadable line is answered under the id
 * it still shows, else -1 (no request of the driver).
 */
export async function dialReply(line: string, d: DialReplyDeps): Promise<AgentReply> {
  let id = -1
  let op = '?'
  const refuse = (code: MacErrorCode, text: string): AgentReply => {
    // Its own file unwritable (a full disk): the code still goes back.
    try { d.keep(`${new Date().toISOString()} ${op} ${code}: ${text}\n`) } catch { /* the answer is the code */ }
    return { id, ok: false, error: code }
  }
  try {
    let req: { id?: unknown; op?: unknown; args?: unknown }
    try { req = JSON.parse(line) as typeof req } catch { id = Number(/"id":\s*(\d{1,15})\b/.exec(line)?.[1] ?? -1); return refuse('bad-request', line.slice(0, 500)) }
    if (req && typeof req === 'object' && Number.isInteger(req.id)) id = req.id as number
    if (!req || typeof req !== 'object' || id < 0 || typeof req.op !== 'string' || !(req.args === undefined || Array.isArray(req.args))) return refuse('bad-request', line.slice(0, 500))
    op = req.op
    const args = (req.args ?? []) as unknown[]
    let no: DialRefusal | null
    try { no = dialRefusal(op, args, d.root, d.ofRun) } catch (err) { return refuse('refused-unchecked', errorText(err)) }
    if (no) return refuse(no.code, no.text)
    const value = dialAnswer(op, await d.run(op, args), (text) => { refuse('op-failed', text) }) ?? null
    // Here, not where it is sent: an answer that is no JSON is an error of this request.
    JSON.stringify(value)
    return { id, ok: true, value }
  } catch (err) { return refuse(errorCodeOf(err), errorText(err)) }
}
