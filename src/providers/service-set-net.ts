/**
 * A service set's own walnut-net identity on the host (net-config-core.ts netStateDir: the set's
 * `<set>/net`, its own key, address, config, control socket and UDP port), for the leader that
 * pairs with it over the link it already holds to the host (service-set-move-link.ts). The two
 * walnut-nets of the machine never touch each other; these two words are the only bridge:
 *
 *   walnut daemon net-id --walnut <walnutId> [--walnut-home <dir>] --request <base64url JSON>
 *     The set's own daemon (its loopback door, `<runtime dir>/daemon.port`, whose hello must name
 *     the set) takes the request as its `net.configure`: the leader's member list, the one every
 *     joined machine is handed (core/net/net-mac.ts). That writes the set's config by the daemon's
 *     own rules and starts the set's walnut-net. Prints {"ok":true,"endpointId","addrs"}.
 *   walnut daemon net-forget --member <endpointId> [--relays <base64url JSON list>]
 *     The default set's walnut-net (today's ~/.local/state/open-walnut/net, maybe another Walnut's)
 *     no longer lets that one endpoint in: its entry leaves config.json and the running walnut-net
 *     reloads. Nothing else in the file changes; with no such entry nothing is written. The leader
 *     sends it only for itself, after its move is confirmed.
 *     `--relays` names the leader's own relay. When its entry is the only one and the list's relay is
 *     that one, the whole network there is this leader's (a push replaces the list whole), so its own
 *     daemon turns it off (`net.configure {enabled:false, onlyIf}`): 2026-12-30, a machine moved on
 *     11-25 still kept a walnut-net on the leaver's relay, letting nobody in.
 *
 * Every answer is one JSON line on stdout ({"ok":false,"code","message"} when not done).
 */
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { WebSocket } from '#ws'
import { setTimeout as delay } from 'node:timers/promises'
import { performance } from 'node:perf_hooks'
import { ID_RE, netConfigTextHash, netStateDir } from './net-config-core.js'
import { netControlCall, netControlPath } from './net-control.js'
import { chooseServiceSet } from './service-set-choice.js'
import { serviceSetIdOf, serviceSetLine } from './service-set.js'
import { accountInfo } from '../lib/account.js'
import { localProductionDaemonDir } from '../lib/daemon-dir.js'
import { nothingListens } from '../lib/nothing-listens.js'

export const NET_ID_ACTION = 'net-id'
export const NET_FORGET_ACTION = 'net-forget'
export const SERVICE_SET_NET_ACTIONS: readonly string[] = [NET_ID_ACTION, NET_FORGET_ACTION]

/** How long the set's daemon may take to listen, and its walnut-net to come up (a first one downloads its build). */
const DOOR_WAIT_MS = 30_000
const NET_UP_WAIT_MS = 200_000
/**
 * The whole of `net-id` on the host, every wait above within it: the leader waits this long plus the
 * line's start (service-set-net-pair.ts NET_ID_TIMEOUT_MS), so it never gives up on a pairing the
 * host still finishes. net-binary.ts FETCH_TIMEOUT_MS (180 s) fits in it with the door and hello.
 */
export const NET_ID_BUDGET_MS = 230_000

type Answer = { ok: true } & Record<string, unknown> | { ok: false; code: string; message: string }

const refuse = (code: string, message: string): Answer => ({ ok: false, code, message })

/** The leader's request, as it wrote it (base64url JSON of a net.configure); null when it does not read. */
export function decodeNetRequest(b64: string | undefined): Record<string, unknown> | null {
  if (!b64 || !/^[A-Za-z0-9_-]{1,65536}$/.test(b64)) return null
  try {
    const v = JSON.parse(Buffer.from(b64, 'base64url').toString('utf8')) as unknown
    if (!v || typeof v !== 'object' || Array.isArray(v)) return null
    const r = v as Record<string, unknown>
    // Pairing lets the leader in; it never turns the set's network off (leaving does, service-set-provision.ts).
    if (r.enabled === false || !Array.isArray(r.members) || !r.members.some((m) => (m as { accept?: unknown })?.accept === true)) return null
    return r
  } catch { return null }
}

export function encodeNetRequest(req: Record<string, unknown>): string {
  return Buffer.from(JSON.stringify(req), 'utf8').toString('base64url')
}

/** Commands on a daemon's loopback door, one after another; each answer, or null at the deadline. */
export async function askDoor(port: number, cmds: Array<Record<string, unknown>>, timeoutMs: number): Promise<Array<Record<string, unknown>> | null> {
  return new Promise((resolve) => {
    const socket = new WebSocket(`ws://127.0.0.1:${port}`, { maxPayload: 1024 * 1024 })
    const answers: Array<Record<string, unknown>> = []
    let done = false
    const finish = (v: Array<Record<string, unknown>> | null) => {
      if (done) return
      done = true
      clearTimeout(timer)
      socket.terminate()
      resolve(v)
    }
    const timer = setTimeout(() => finish(null), timeoutMs)
    const next = () => {
      if (answers.length === cmds.length) return finish(answers)
      socket.send(JSON.stringify({ ...cmds[answers.length], id: answers.length + 1 }))
    }
    socket.on('error', () => finish(null))
    socket.on('close', () => finish(null))
    socket.on('open', next)
    socket.on('message', (raw) => {
      try {
        const v = JSON.parse(raw.toString()) as Record<string, unknown>
        if (v?.id !== answers.length + 1) return
        answers.push(v)
        next()
      } catch { finish(null) }
    })
  })
}

async function doorPort(runtimeDir: string, waitMs: number): Promise<number | null> {
  const end = performance.now() + waitMs
  for (;;) {
    const text = await fs.promises.readFile(path.join(runtimeDir, 'daemon.port'), 'utf8').catch(() => '')
    const port = Number(text.trim() || 'x')
    if (Number.isInteger(port) && port > 0 && port <= 65535) return port
    if (performance.now() >= end) return null
    await delay(500)
  }
}

export interface NetIdInput {
  walnutId: string
  walnutHome?: string
  request: Record<string, unknown>
  /** Tests: the account and dirs (default: this process's). */
  home?: string
  uid?: number
  platform?: 'linux' | 'darwin'
  defaultRuntimeDir?: string
  doorWaitMs?: number
  netWaitMs?: number
  /** The whole run's bound (NET_ID_BUDGET_MS). */
  budgetMs?: number
}

/** `net-id`: the set's walnut-net configured with the leader's list and running; its endpoint id. */
export async function serviceSetNetId(i: NetIdInput): Promise<{ set: string; answer: Answer }> {
  const home = i.home ?? os.homedir()
  const choice = await chooseServiceSet({
    platform: i.platform ?? (process.platform as 'linux' | 'darwin'), home, walnutId: i.walnutId, serveHome: i.walnutHome,
    defaultRuntimeDir: i.defaultRuntimeDir ?? localProductionDaemonDir(), uid: i.uid ?? accountInfo().uid, claim: false,
  })
  const set = choice.set
  if (!set.id) return { set: '', answer: refuse('default_set', 'this Walnut holds the default service here: it keeps the machine\'s walnut-net, nothing to pair') }
  // Every wait below ends at the run's one deadline.
  const deadline = performance.now() + (i.budgetMs ?? NET_ID_BUDGET_MS)
  const left = (ms: number) => Math.max(1, Math.min(ms, deadline - performance.now()))
  const port = await doorPort(set.runtimeDir, left(i.doorWaitMs ?? DOOR_WAIT_MS))
  if (port === null) return { set: set.id, answer: refuse('not_running', `this Walnut's own service is not running here (no ${path.join(set.runtimeDir, 'daemon.port')})`) }
  // The hello first, alone: a daemon that is not this set's (the machine's default one) is asked nothing more.
  const hello = (await askDoor(port, [{ cmd: 'hello' }], left(15_000)))?.[0]
  if (!hello) return { set: set.id, answer: refuse('no_answer', 'this Walnut\'s own service did not answer on its door') }
  if (hello.serviceSet !== set.id) return { set: set.id, answer: refuse('not_set_daemon', `the Walnut server on ${path.join(set.runtimeDir, 'daemon.port')} is not this Walnut's own service`) }
  // The command last: a `cmd` key in the request never changes what is asked.
  const conf = (await askDoor(port, [{ ...i.request, cmd: 'net.configure' }], left(NET_UP_WAIT_MS)))?.[0]
  if (!conf) return { set: set.id, answer: refuse('no_answer', 'this Walnut\'s own service did not answer net.configure') }
  if (conf.ok !== true || typeof conf.endpointId !== 'string' || !ID_RE.test(conf.endpointId)) {
    return { set: set.id, answer: refuse('net_configure', `its walnut-net did not take the list: ${String(conf.error ?? 'no endpoint id')}`) }
  }
  // Running, and its addresses (a first walnut-net may still be downloading its build).
  const end = Math.min(deadline, performance.now() + (i.netWaitMs ?? NET_UP_WAIT_MS))
  for (;;) {
    const st = (await askDoor(port, [{ cmd: 'net.status' }], left(10_000)))?.[0]
    const node = st?.node as { addrs?: unknown } | null | undefined
    if (st?.running === true) {
      const addrs = Array.isArray(node?.addrs) ? (node!.addrs as unknown[]).filter((a): a is string => typeof a === 'string').slice(0, 16) : []
      return { set: set.id, answer: { ok: true, endpointId: conf.endpointId, addrs } }
    }
    if (performance.now() >= end) return { set: set.id, answer: refuse('net_not_running', `its walnut-net is not running yet (${String(st?.lastError ?? 'no status')})`) }
    await delay(1_000)
  }
}

/** `members` without `member`'s entry, or null when the config does not read or has no such entry. */
function withoutMember(text: string, member: string): string | null {
  let cfg: Record<string, unknown>
  try { cfg = JSON.parse(text) as Record<string, unknown> } catch { return null }
  if (!cfg || typeof cfg !== 'object' || !Array.isArray(cfg.members)) return null
  const members = cfg.members as Array<{ id?: unknown }>
  const rest = members.filter((m) => m?.id !== member)
  return rest.length === members.length ? null : JSON.stringify({ ...cfg, members: rest }, null, 2) + '\n'
}

/**
 * Write `text` over `file` only while it still holds `was`: read again right before the rename, so
 * a write by the default's own supervisor (another Walnut's) in between is never lost. False when it changed.
 */
function replaceIfUnchanged(file: string, was: string, text: string): boolean {
  const tmp = `${file}.tmp-${process.pid}-forget`
  fs.writeFileSync(tmp, text, { mode: 0o600 })
  let now: string | null = null
  try { now = fs.readFileSync(file, 'utf8') } catch { /* gone */ }
  if (now !== was) { fs.rmSync(tmp, { force: true }); return false }
  fs.renameSync(tmp, file)
  return true
}

const FORGET_TRIES = 5

/** The leaver's own relays, as `--relays` carries them; empty when it names none or it does not read. */
export function decodeRelays(b64: string | undefined): string[] {
  if (!b64 || !/^[A-Za-z0-9_-]{1,8192}$/.test(b64)) return []
  try {
    const v = JSON.parse(Buffer.from(b64, 'base64url').toString('utf8')) as unknown
    return Array.isArray(v) ? v.filter((r): r is string => typeof r === 'string' && r.length > 0) : []
  } catch { return [] }
}

/** The leader's words for it: ` --relays …`, or nothing with no relay of its own (public relays or none name nobody). */
export function relaysWords(relays: unknown): string {
  const own = Array.isArray(relays) ? relays.filter((r): r is string => typeof r === 'string' && r.length > 0) : []
  return own.length ? ` --relays ${Buffer.from(JSON.stringify(own), 'utf8').toString('base64url')}` : ''
}

/**
 * All of this network was the leaver's: its entry lets it in (`accept`: a list handed to a host; in a
 * list of a Walnut that dials from here the others are not let in), nobody else is on it, and its
 * relay is the leaver's own.
 */
function onlyTheLeavers(text: string, member: string, relays: readonly string[]): boolean {
  const cfg = JSON.parse(text) as { members: Array<{ id?: unknown; accept?: unknown }>; phones?: unknown; relays?: unknown }
  if (cfg.members.length !== 1 || cfg.members[0]?.id !== member || cfg.members[0].accept !== true) return false
  if (Array.isArray(cfg.phones) && cfg.phones.length) return false
  const at = (r: unknown) => String(r).replace(/\/+$/, '')
  const own = new Set(relays.map(at))
  return Array.isArray(cfg.relays) && cfg.relays.length > 0 && cfg.relays.every((r) => own.has(at(r)))
}

/** Each wait of turning the network off, all within the leader's 30 s for the line. */
const OFF_ASK_MS = 5_000
const OFF_CONFIGURE_MS = 15_000

/** Nothing listens on this loopback port: refused at once. A port that takes the call but says nothing is a busy one. */
async function portRefuses(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const sock = net.connect({ port, host: '127.0.0.1', timeout: OFF_ASK_MS })
    const end = (v: boolean) => { sock.destroy(); resolve(v) }
    sock.once('connect', () => end(false))
    sock.once('timeout', () => end(false))
    sock.once('error', (err) => end(nothingListens(err)))
  })
}

/**
 * The default's walnut-net, all the leaver's, is turned off by the daemon that runs it (its config
 * names that daemon's port file), only while its config is still `before`: that daemon checks it in
 * its own configure queue (net-off-if-v1), so another Walnut's list sent meanwhile stays on. With no
 * daemon and no walnut-net running, the config goes here.
 *
 * 'again': the config changed meanwhile, read it again. 'entry': a daemon older than net-off-if-v1,
 * so only the entry goes. A refusal leaves everything, and the leader asks again at its next look.
 */
async function turnDefaultNetOff(dir: string, file: string, before: string): Promise<Answer | 'again' | 'entry'> {
  const cfg = JSON.parse(before) as { daemonPortFile?: unknown; control?: unknown }
  const runtimeDir = typeof cfg.daemonPortFile === 'string' && path.isAbsolute(cfg.daemonPortFile) ? path.dirname(cfg.daemonPortFile) : ''
  const port = runtimeDir ? await doorPort(runtimeDir, 0) : null
  if (port !== null && !(await portRefuses(port))) {
    const hello = (await askDoor(port, [{ cmd: 'hello' }], OFF_ASK_MS))?.[0]
    if (hello?.ok !== true) return refuse('no_answer', 'the machine\'s Walnut server did not answer on its door')
    // A left-over port file may name a port another daemon listens on now (another account's, a test's): it says its own dir.
    if (hello.serviceSet || hello.dir !== runtimeDir) return refuse('not_default_daemon', `the Walnut server on port ${port} is not the machine's default one; its walnut-net is left as it is`)
    if (!Array.isArray(hello.capabilities) || !hello.capabilities.includes('net-off-if-v1')) return 'entry'
    const off = (await askDoor(port, [{ cmd: 'net.configure', enabled: false, onlyIf: netConfigTextHash(before) }], OFF_CONFIGURE_MS))?.[0]
    if (off?.ok !== true) return refuse('still_on', `the machine's walnut-net was not turned off: ${String(off?.error ?? 'no answer')}`)
    return off.kept === true ? 'again' : { ok: true, changed: true, off: true }
  }
  const control = typeof cfg.control === 'string' && path.isAbsolute(cfg.control) ? cfg.control : netControlPath(dir)
  try {
    await netControlCall(control, { op: 'hello' }, OFF_ASK_MS)
    return refuse('no_answer', 'the machine\'s walnut-net runs, and its Walnut server is not reached')
  } catch (err) {
    if (!nothingListens(err)) return refuse('no_answer', `the machine's walnut-net did not answer: ${(err as Error).message}`)
  }
  let now: string | null = null
  try { now = fs.readFileSync(file, 'utf8') } catch { /* gone */ }
  if (now !== before) return 'again'
  // In the same tick as the read above, so nothing is written between them.
  fs.rmSync(file, { force: true })
  fs.rmSync(path.join(dir, 'config.last-good.json'), { force: true })
  return { ok: true, changed: true, off: true }
}

/**
 * `net-forget`: the default set's walnut-net lets `member` in no longer (only that entry; nothing else
 * changes), and is turned off when all of it was the leaver's (`relays`, the header).
 */
export async function forgetDefaultNetMember(member: string, home = os.homedir(), t: { beforeReplace?: (attempt: number) => void; relays?: readonly string[] } = {}): Promise<Answer> {
  if (!ID_RE.test(member)) return refuse('bad_member', 'the member must be an endpoint id')
  const dir = netStateDir({ serviceStateDir: null, prodDaemon: true, daemonDir: '/', home })
  const file = path.join(dir, 'config.json')
  let before = ''
  let text: string | null = null
  for (let attempt = 0; ; attempt++) {
    try { before = fs.readFileSync(file, 'utf8') } catch { return { ok: true, changed: false } }
    try { JSON.parse(before) } catch { return refuse('unreadable', `${file} does not read; it is left as it is`) }
    text = withoutMember(before, member)
    if (text === null) return { ok: true, changed: false }
    t.beforeReplace?.(attempt)
    const off = onlyTheLeavers(before, member, t.relays ?? []) ? await turnDefaultNetOff(dir, file, before) : 'entry'
    if (typeof off === 'object') return off
    if (off === 'entry' && replaceIfUnchanged(file, before, text)) break
    if (attempt + 1 >= FORGET_TRIES) return refuse('busy', `${file} kept changing while this member was taken off; it is left as it is`)
  }
  // The config its walnut-net last came up on: its supervisor puts that back on a failed start or a
  // refused reload, which must not bring the entry back.
  const good = path.join(dir, 'config.last-good.json')
  for (let attempt = 0; attempt < FORGET_TRIES; attempt++) {
    let was: string
    try { was = fs.readFileSync(good, 'utf8') } catch { break }
    const next = withoutMember(was, member)
    if (next === null || replaceIfUnchanged(good, was, next)) break
  }
  const cfg = JSON.parse(text) as Record<string, unknown>
  const control = typeof cfg.control === 'string' && path.isAbsolute(cfg.control) ? cfg.control : netControlPath(dir)
  let res: Record<string, unknown>
  try {
    res = await netControlCall(control, { op: 'reload' }, 10_000)
  } catch {
    // None runs: the file holds the list it starts on.
    return { ok: true, changed: true, reloaded: false }
  }
  if (res.ok !== true && res.error !== 'shutting down') {
    // Refused: the file goes back to what that walnut-net runs, as its own supervisor does (net-core.ts reload).
    replaceIfUnchanged(file, text, before)
    return refuse('reload_refused', `the machine's walnut-net refused the list without this member: ${String(res.error ?? 'invalid')}`)
  }
  return { ok: true, changed: true, reloaded: true }
}

function flag(args: string[], name: string): string | undefined {
  const at = args.indexOf(name)
  return at >= 0 ? args[at + 1] : undefined
}

/** `walnut daemon net-id|net-forget …` (daemon-service-cli.ts): one JSON line; exit 0 when ok. */
export async function runServiceSetNetArgs(args: string[]): Promise<number> {
  const print = (a: Answer): number => { process.stdout.write(JSON.stringify(a) + '\n'); return a.ok ? 0 : 1 }
  if (args[0] === NET_FORGET_ACTION) return print(await forgetDefaultNetMember((flag(args, '--member') ?? '').toLowerCase(), undefined, { relays: decodeRelays(flag(args, '--relays')) }))
  const walnutId = flag(args, '--walnut') ?? ''
  serviceSetIdOf(walnutId)
  const walnutHome = flag(args, '--walnut-home')
  if (walnutHome !== undefined && !path.isAbsolute(walnutHome)) throw new Error('--walnut-home requires the absolute data dir of the Walnut it is for')
  const request = decodeNetRequest(flag(args, '--request'))
  if (!request) return print(refuse('bad_request', '--request must be the base64url JSON of a member list that lets its leader in'))
  const { set, answer } = await serviceSetNetId({ walnutId, ...(walnutHome ? { walnutHome } : {}), request })
  // The set it acted for first, as every `walnut daemon … --walnut` line (service-set.ts serviceSetLine).
  process.stdout.write(`${serviceSetLine(set)}\n`)
  return print(answer)
}
