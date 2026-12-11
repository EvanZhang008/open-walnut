/**
 * The net-sim measurements, run inside the leader machine against its own Walnut server
 * (loopback, so no credential): what a person and a session feel on the host while the
 * network between the two machines is shaped by netsim.sh.
 *
 *   bun measure.ts --profile NAME --mode steady --runs N --out FILE
 *   bun measure.ts --profile NAME --mode event --duration S --out FILE
 *
 * steady: N sequential `host_exec echo ok` runs (the path a session's host_exec takes: the
 * leader's host-exec core, its daemon link over walnut-net, the host's daemon), the same
 * number of pings on a socket of our own through the same walnut-net forward port (the link's
 * floor: walnut-net, the relay and the network, no Walnut server in it), HTTP pings of the
 * relay, then session starts on the host (through the follower when the host runs its
 * sessions) and history reads of each.
 *
 * event: a probe every 2 s (host_exec and the link floor, each on its own clock so one that
 * hangs never stops the next) for S seconds, while netsim.sh cuts or moves the link; then one
 * session start and one history read. The controller writes when it cut and mended the link
 * to /sim/run/events.jsonl; recovery is read off the timeline afterwards (summary.ts).
 *
 * Both modes count the leader's log lines that tell the link's story (LOG_PATTERNS) between
 * the run's start and end, in its own server log and its walnut-net log.
 */
import fs from 'node:fs'
import path from 'node:path'
import { execFile } from 'node:child_process'

const argv = process.argv.slice(2)
const opt = (name: string, dflt?: string): string => {
  const i = argv.indexOf(`--${name}`)
  if (i >= 0 && argv[i + 1] !== undefined) return argv[i + 1]
  if (dflt === undefined) throw new Error(`--${name} is required`)
  return dflt
}
const PROFILE = opt('profile')
const MODE = opt('mode', 'steady') as 'steady' | 'event'
const RUNS = Number(opt('runs', '20'))
const DURATION_S = Number(opt('duration', '150'))
const OUT = opt('out')
const SESSIONS = Number(opt('sessions', '3'))
/** Steady probes go out on a clock (one set every GAP ms), so a run spans a minute or so and meets the bursts a busy leader sends. */
const GAP_MS = Number(opt('gap', process.env.NETSIM_PROBE_GAP_MS ?? '2000'))
const HOST = process.env.NETSIM_HOST ?? 'simdev'
const RUN_DIR = '/sim/run'
const boot = JSON.parse(fs.readFileSync(path.join(RUN_DIR, 'leader.json'), 'utf8')) as { port: number; taskId: string; sid: string }
const ids = JSON.parse(fs.readFileSync(path.join(RUN_DIR, 'ids.json'), 'utf8')) as { leader: string; follower: string }
const BASE = `http://127.0.0.1:${boot.port}`
const DAEMON_DIR = process.env.WALNUT_DAEMON_DIR ?? path.join(RUN_DIR, 'daemon')
const EXEC_TIMEOUT_MS = 60_000
const t0 = Date.now()
const rel = () => Date.now() - t0

/** The leader's log lines that say what the link did; counted per run. */
export const LOG_PATTERNS: Record<string, RegExp> = {
  noAnswerFromFollower: /no answer from the follower/,
  noAnswerFromHost: /no answer from the (?!follower)/,
  readsGateShut: /does not answer reads/,
  historyDegraded: /host history read degraded|host read answered degraded/,
  historyFailedSlowly: /host history read failed slowly/,
  linesWentAgain: /its lines did not reach its host; they go again/,
  pongStale: /no pong received, connection stale/,
  netReconnected: /host network machine reconnected/,
  netConnected: /host network machine connected/,
  disconnected: /DaemonConnection[^"]*disconnect|connection lost|link (?:went|is) down/i,
  channelDialFailed: /session channel: dialing the host failed/,
  requestNotSent: /the request did not reach the host/,
  copiesRoundFailed: /copies: round failed|replica: round failed/,
  connectionLost: /connection lost, scheduling reconnect/,
  bulkTimeout: /bulk command timeout/,
  commandTimeout: /daemon command timeout/,
  probeClosing: /no answer to a liveness probe[^\n]*"closing":true/,
  netHold: /a silent host network link held or closed/,
}
/** Kinds whose lines are kept whole (a few each): what was sent before a loss, what timed out. */
const SAMPLE_KINDS = new Set(['connectionLost', 'noAnswerFromFollower', 'pongStale', 'commandTimeout', 'netReconnected', 'probeClosing', 'netHold'])
const samples: Record<string, string[]> = {}
const NET_PATTERNS: Record<string, RegExp> = {
  relayDialNoAnswer: /dial through the relay did not answer/,
  relayDialFailed: /dial through the relay failed/,
  forwardNoStream: /forward: no stream to the member/,
  connectedToMember: /"connected to member"/,
  memberDisconnected: /member disconnected/,
}

function logFiles(): string[] {
  const out: string[] = []
  // The server's log dir: its daemon dir when WALNUT_DAEMON_DIR is set (constants.ts LOG_DIR), else /tmp/open-walnut.
  for (const dir of [DAEMON_DIR, '/tmp/open-walnut']) {
    try { for (const f of fs.readdirSync(dir)) if (/^open-walnut-.*\.log$/.test(f)) out.push(path.join(dir, f)) } catch { /* none here */ }
  }
  return out
}
function netLogFile(): string | null {
  for (const d of [path.join(DAEMON_DIR, 'net'), path.join(process.env.HOME ?? '/sim/home', '.local/state/open-walnut/net')]) {
    const f = path.join(d, 'walnut-net.log')
    if (fs.existsSync(f)) return f
  }
  return null
}
function sizes(files: string[]): Record<string, number> {
  const o: Record<string, number> = {}
  for (const f of files) { try { o[f] = fs.statSync(f).size } catch { o[f] = 0 } }
  return o
}
/** Lines written since `from` (byte offsets), counted by pattern. Read as a stream: the log can be large. */
async function countSince(from: Record<string, number>, files: string[], patterns: Record<string, RegExp>): Promise<Record<string, number>> {
  const counts: Record<string, number> = Object.fromEntries(Object.keys(patterns).map((k) => [k, 0]))
  for (const f of files) {
    const start = from[f] ?? 0
    let text = ''
    try { text = await Bun.file(f).slice(start).text() } catch { continue }
    for (const line of text.split('\n')) {
      for (const [k, re] of Object.entries(patterns)) {
        if (!re.test(line)) continue
        counts[k]++
        if (SAMPLE_KINDS.has(k) && (samples[k] ??= []).length < 6) samples[k].push(line.slice(0, 700))
      }
    }
  }
  return counts
}

interface Probe { kind: string; t: number; ms: number; ok: boolean; status?: number; error?: string; detail?: Record<string, unknown> }
const probes: Probe[] = []
const record = (p: Probe) => { probes.push(p); if (process.env.NETSIM_VERBOSE) console.error(JSON.stringify(p)) }

async function http(method: string, p: string, body?: unknown, headers: Record<string, string> = {}, timeoutMs = EXEC_TIMEOUT_MS): Promise<{ status: number; json: Record<string, unknown>; headers: Headers }> {
  const r = await fetch(BASE + p, {
    method, headers: { 'content-type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs),
  })
  const text = await r.text()
  let json: Record<string, unknown> = {}
  try { json = JSON.parse(text) } catch { json = { text: text.slice(0, 300) } }
  return { status: r.status, json, headers: r.headers }
}

const short = (e: unknown) => String(e instanceof Error ? e.message : e).slice(0, 300)

async function hostExec(): Promise<Probe> {
  const t = rel()
  const s = performance.now()
  try {
    const r = await http('POST', `/api/v1/hosts/${HOST}/exec`, { command: 'echo ok', timeout_ms: 30_000 }, { 'x-walnut-caller-sid': boot.sid })
    const out = String(r.json.output ?? '')
    const ok = r.status === 200 && r.json.exitCode === 0 && out.includes('ok')
    return { kind: 'hostExec', t, ms: Math.round(performance.now() - s), ok, status: r.status, ...(ok ? {} : { error: String(r.json.error ?? r.json.outcome ?? out).slice(0, 300) }) }
  } catch (e) {
    return { kind: 'hostExec', t, ms: Math.round(performance.now() - s), ok: false, error: short(e) }
  }
}

// ---- the link's floor: our own WebSocket to the host's daemon through the same walnut-net forward port

function wsOpen(url: string, timeoutMs: number): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url)
    const t = setTimeout(() => { try { ws.close() } catch { /* gone */ } reject(new Error('open timed out')) }, timeoutMs)
    ws.onopen = () => { clearTimeout(t); resolve(ws) }
    ws.onerror = () => { clearTimeout(t); reject(new Error('open failed')) }
  })
}
let rpcId = 1
function wsAsk(ws: WebSocket, cmd: string, params: Record<string, unknown>, timeoutMs: number): Promise<Record<string, unknown>> {
  const id = rpcId++
  return new Promise((resolve, reject) => {
    const on = (ev: MessageEvent) => {
      let m: Record<string, unknown>
      try { m = JSON.parse(String(ev.data)) } catch { return }
      if (m.id !== id) return
      clearTimeout(t); ws.removeEventListener('message', on); resolve(m)
    }
    const t = setTimeout(() => { ws.removeEventListener('message', on); reject(new Error(`${cmd}: no answer in ${timeoutMs} ms`)) }, timeoutMs)
    ws.addEventListener('message', on)
    ws.send(JSON.stringify({ id, cmd, ...params }))
  })
}
let floorWs: WebSocket | null = null
async function floorSocket(): Promise<WebSocket> {
  if (floorWs && floorWs.readyState === WebSocket.OPEN) return floorWs
  const localPort = Number(fs.readFileSync(path.join(DAEMON_DIR, 'daemon.port'), 'utf8').trim())
  const local = await wsOpen(`ws://127.0.0.1:${localPort}`, 5_000)
  try {
    const f = await wsAsk(local, 'net.forward', { to: ids.follower }, 30_000)
    if (!f.ok || !f.port) throw new Error(`net.forward: ${String(f.error ?? 'no port')}`)
    floorWs = await wsOpen(`ws://127.0.0.1:${f.port}`, 30_000)
    return floorWs
  } finally { local.close() }
}
async function linkFloor(): Promise<Probe> {
  const t = rel()
  const s = performance.now()
  try {
    const ws = await floorSocket()
    const opened = Math.round(performance.now() - s)
    const s2 = performance.now()
    await wsAsk(ws, 'ping', {}, 30_000)
    return { kind: 'linkFloor', t, ms: Math.round(performance.now() - s2), ok: true, ...(opened > 5 ? { detail: { openMs: opened } } : {}) }
  } catch (e) {
    try { floorWs?.close() } catch { /* gone */ }
    floorWs = null
    return { kind: 'linkFloor', t, ms: Math.round(performance.now() - s), ok: false, error: short(e) }
  }
}

async function relayPing(): Promise<Probe> {
  const t = rel()
  const s = performance.now()
  try {
    const r = await fetch('http://relay:3340/ping', { signal: AbortSignal.timeout(10_000) })
    await r.text()
    return { kind: 'relayHttp', t, ms: Math.round(performance.now() - s), ok: r.ok, status: r.status }
  } catch (e) { return { kind: 'relayHttp', t, ms: Math.round(performance.now() - s), ok: false, error: short(e) } }
}

function icmp(count: number): Promise<Probe> {
  const t = rel()
  return new Promise((resolve) => {
    execFile('ping', ['-c', String(count), '-i', '0.2', '-q', '-W', '2', 'relay'], { timeout: count * 3000 + 5000 }, (err, stdout) => {
      const m = /= ([\d.]+)\/([\d.]+)\/([\d.]+)\//.exec(String(stdout))
      const loss = /([\d.]+)% packet loss/.exec(String(stdout))
      resolve({ kind: 'icmp', t, ms: m ? Math.round(Number(m[2])) : -1, ok: !!m, detail: { min: m ? Number(m[1]) : null, max: m ? Number(m[3]) : null, lossPct: loss ? Number(loss[1]) : null }, ...(m ? {} : { error: short(err ?? stdout) }) })
    })
  })
}

async function sessionStart(): Promise<{ probe: Probe; sessionId: string | null }> {
  const t = rel()
  const s = performance.now()
  try {
    // A task of its own each time: a task holds one active session.
    const r = await http('POST', '/api/v1/sessions', { cwd: '/sim/home', host: HOST, message: 'hello from the network drill', taskTitle: `Drill session ${PROFILE} ${rel()}`, project: 'Drill' }, {}, 90_000)
    const sessionId = typeof r.json.sessionId === 'string' ? r.json.sessionId : null
    const ok = r.status === 201 && !!sessionId
    return { probe: { kind: 'sessionStart', t, ms: Math.round(performance.now() - s), ok, status: r.status, ...(ok ? {} : { error: JSON.stringify(r.json).slice(0, 300) }) }, sessionId }
  } catch (e) { return { probe: { kind: 'sessionStart', t, ms: Math.round(performance.now() - s), ok: false, error: short(e) }, sessionId: null } }
}

/** The session's reply arrived (the mock answers "echo: <words>"): the start reached the host and came back. */
async function replyArrived(sessionId: string, waitMs: number): Promise<Probe> {
  const t = rel()
  const s = performance.now()
  let last = ''
  while (performance.now() - s < waitMs) {
    try {
      const r = await http('GET', `/api/v1/sessions/${sessionId}/history?tail=20`, undefined, {}, 30_000)
      last = `${r.status}`
      if (r.status === 200 && JSON.stringify(r.json).includes('echo: hello from the network drill')) {
        return { kind: 'firstReply', t, ms: Math.round(performance.now() - s), ok: true }
      }
    } catch (e) { last = short(e) }
    await Bun.sleep(1000)
  }
  return { kind: 'firstReply', t, ms: Math.round(performance.now() - s), ok: false, error: `no reply in ${waitMs} ms (last ${last})` }
}

async function historyRead(sessionId: string): Promise<Probe> {
  const t = rel()
  const s = performance.now()
  try {
    const r = await http('GET', `/api/v1/sessions/${sessionId}/history?tail=50`, undefined, {}, 60_000)
    const marks: Record<string, string> = {}
    r.headers.forEach((v, k) => { if (k.startsWith('x-walnut')) marks[k] = v.slice(0, 120) })
    const ok = r.status === 200
    return { kind: 'historyRead', t, ms: Math.round(performance.now() - s), ok, status: r.status, detail: marks, ...(ok ? {} : { error: JSON.stringify(r.json).slice(0, 300) }) }
  } catch (e) { return { kind: 'historyRead', t, ms: Math.round(performance.now() - s), ok: false, error: short(e) } }
}

/** A session on the host whose first reply came, for the event's history reads (null: none started). */
async function readerSession(): Promise<string | null> {
  const { probe, sessionId } = await sessionStart()
  record(probe)
  if (sessionId) record(await replyArrived(sessionId, 60_000))
  return sessionId
}

async function sessionsRound(n: number): Promise<void> {
  for (let i = 0; i < n; i++) {
    const { probe, sessionId } = await sessionStart()
    record(probe)
    if (!sessionId) continue
    record(await replyArrived(sessionId, 60_000))
    for (let k = 0; k < 3; k++) record(await historyRead(sessionId))
  }
}

async function steady(): Promise<void> {
  record(await icmp(20))
  for (let i = 0; i < RUNS; i++) {
    const next = Date.now() + GAP_MS
    record(await hostExec())
    record(await linkFloor())
    record(await relayPing())
    const left = next - Date.now()
    if (left > 0) await Bun.sleep(left)
  }
  await sessionsRound(SESSIONS)
}

async function event(): Promise<void> {
  // NETSIM_EVENT_READS=1: a session page open through the event, its history read every 2 s too (each
  // read asks the link whether it answers: the probe that closed a link in a shuttle's outages, 2026-12-11).
  const readSid = process.env.NETSIM_EVENT_READS === '1' ? await readerSession() : null
  const until = Date.now() + DURATION_S * 1000
  const inflight = { hostExec: 0, linkFloor: 0, historyRead: 0 }
  const tick = (kind: 'hostExec' | 'linkFloor' | 'historyRead', fn: () => Promise<Probe>) => {
    if (inflight[kind] >= 4) { record({ kind, t: rel(), ms: 0, ok: false, error: 'skipped: 4 still running' }); return }
    inflight[kind]++
    void fn().then(record).finally(() => { inflight[kind]-- })
  }
  while (Date.now() < until) {
    tick('hostExec', hostExec)
    tick('linkFloor', linkFloor)
    if (readSid) tick('historyRead', () => historyRead(readSid))
    await Bun.sleep(2000)
  }
  const end = Date.now() + EXEC_TIMEOUT_MS + 5000
  while ((inflight.hostExec || inflight.linkFloor || inflight.historyRead) && Date.now() < end) await Bun.sleep(250)
  await sessionsRound(1)
}

/** Bytes this machine sent and received on its network interfaces (the shaped link), for the run's upload and download rates. */
function wireBytes(): { tx: number; rx: number } {
  let tx = 0, rx = 0
  try {
    for (const i of fs.readdirSync('/sys/class/net')) {
      if (i === 'lo') continue
      try {
        tx += Number(fs.readFileSync(`/sys/class/net/${i}/statistics/tx_bytes`, 'utf8'))
        rx += Number(fs.readFileSync(`/sys/class/net/${i}/statistics/rx_bytes`, 'utf8'))
      } catch { /* gone mid-read */ }
    }
  } catch { /* no sysfs */ }
  return { tx, rx }
}
const wire0 = wireBytes()
const files = logFiles()
const netLog = netLogFile()
const startSizes = sizes([...files, ...(netLog ? [netLog] : [])])
const startedAt = new Date().toISOString()
if (MODE === 'event') await event(); else await steady()
const endedAt = new Date().toISOString()
const wire1 = wireBytes()
const secs = (Date.now() - t0) / 1000
// A network change in the run renames the interface and starts its counters over: no rate then.
const wire = wire1.tx >= wire0.tx ? { seconds: Math.round(secs), upKBps: Math.round((wire1.tx - wire0.tx) / 1024 / secs * 10) / 10, downKBps: Math.round((wire1.rx - wire0.rx) / 1024 / secs * 10) / 10 } : null
const allFiles = logFiles()
const logs = await countSince(startSizes, allFiles, LOG_PATTERNS)
const netLogs = netLog ? await countSince(startSizes, [netLog], NET_PATTERNS) : {}
try { floorWs?.close() } catch { /* gone */ }
fs.writeFileSync(OUT, JSON.stringify({ profile: PROFILE, mode: MODE, startedAt, endedAt, t0, runs: RUNS, probes, logs, netLogs, samples, wire }, null, 1))
console.log(JSON.stringify({ wrote: OUT, probes: probes.length, wire, logs, netLogs }))
process.exit(0)
