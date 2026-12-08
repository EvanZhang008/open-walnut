/**
 * What the plugin backend rehearsal (plugin-backend-rehearsal.ts) adds to the console world
 * (console-world.ts): the outside services as stand-ins on this computer, and machine A's home seeded
 * before A boots with two plugins, their fake settings and credentials:
 *
 *   jira         the built-in tracker, against a stand-in Jira (its search, issue and myself routes);
 *   acme-relay   an installed plugin (in the home's plugins folder, no jobs) with a route that says
 *                which process runs it, an agent tool that says the same, a route that writes a task
 *                to Walnut, a route that sends one message to the stand-in relay under a send id,
 *                a queue a timer of its own sends from, and a route that writes a credential.
 *
 * The stand-ins listen on this computer's own network address when it has one (not loopback), so a
 * plugin's write to them is a write to an account for the network guard (copy-network-guard.ts).
 * Fake data only: no real service, no real account, nothing outside the rehearsal's root.
 */
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import YAML from 'yaml'
import type { ConsoleWorld } from './console-world.js'

export const RELAY_ID = 'acme-relay'
export const RELAY_TOOL = 'acme_relay_whoami'
export const JIRA_PROJECT = 'Tracker'
/** Where a pulled issue lands: its Jira project's key (no mapping is set). */
export const JIRA_PULLED_PROJECT = 'ACME'

/** This computer's first address that is not loopback, else loopback (and the guard then counts only). */
export function standInAddress(): { host: string; loopback: boolean } {
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list ?? []) if (a.family === 'IPv4' && !a.internal) return { host: a.address, loopback: false }
  }
  return { host: '127.0.0.1', loopback: true }
}

export interface StandIns {
  relayUrl: string
  jiraUrl: string
  loopback: boolean
  /** How many times the relay received the send `id`. */
  sent(id: string): number
  /** Every send the relay received, in order. */
  sends(): Array<{ id: string; auth: string; at: number }>
  /** A new issue in the stand-in Jira, from now on in every search. */
  addIssue(key: string, summary: string): void
  /** The searches the stand-in Jira answered since `at`. */
  searchesSince(at: number): number
  close(): Promise<void>
}

function listen(server: http.Server, host: string, port = 0): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, host, () => resolve((server.address() as net.AddressInfo).port))
  })
}

const body = (req: http.IncomingMessage) => new Promise<string>((resolve) => {
  let t = ''
  req.on('data', (c) => { t += String(c) })
  req.on('end', () => resolve(t))
})

const json = (res: http.ServerResponse, status: number, value: unknown) => {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(value))
}

/**
 * `loopback`: listen on 127.0.0.1 only (a stand-in that another computer reaches through a tunnel of the same port,
 * rehearsal (b): nothing of a run listens on a non-loopback address); else on this computer's own address when it has one.
 * `relayPort`: the relay's port (one the tunnel may bind under the same number on the other computer: below both ephemeral
 * ranges, RemoteWorld.reversePort); else the OS's pick.
 */
export async function startStandIns(o: { loopback?: boolean; relayPort?: number } = {}): Promise<StandIns> {
  const { host, loopback } = o.loopback ? { host: '127.0.0.1', loopback: true } : standInAddress()
  const log: Array<{ id: string; auth: string; at: number }> = []
  const relay = http.createServer(async (req, res) => {
    const text = await body(req)
    if (req.method === 'POST' && req.url === '/send') {
      const id = (() => { try { return String((JSON.parse(text) as { id?: unknown }).id ?? '') } catch { return '' } })()
      log.push({ id, auth: String(req.headers.authorization ?? ''), at: Date.now() })
      json(res, 200, { received: id })
      return
    }
    json(res, 404, { error: 'no such route' })
  })
  const at = new Date(Date.UTC(2026, 10, 1, 8, 0, 0)).toISOString()
  const issue = (n: number, key: string, summary: string, updated: string) => ({
    id: String(10000 + n), key, self: `/rest/api/3/issue/${key}`,
    fields: {
      summary, status: { name: 'To Do', statusCategory: { key: 'new' } }, priority: { name: 'Medium' },
      project: { key: 'ACME' }, issuetype: { name: 'Task' }, description: null, duedate: null, assignee: null,
      created: updated, updated,
    },
  })
  const issues = [issue(1, 'ACME-1', 'Stand-in issue one', at)]
  const searches: number[] = []
  const jira = http.createServer(async (req, res) => {
    await body(req)
    const url = new URL(req.url ?? '/', 'http://jira')
    if (req.method === 'GET' && url.pathname === '/rest/api/3/myself') return json(res, 200, { accountId: 'acme-user', displayName: 'Acme User' })
    if (req.method === 'GET' && url.pathname === '/rest/api/3/search') {
      searches.push(Date.now())
      return json(res, 200, { startAt: 0, maxResults: 100, total: issues.length, issues })
    }
    const m = /^\/rest\/api\/3\/issue\/([A-Z]+-\d+)(\/transitions)?$/.exec(url.pathname)
    if (m && req.method === 'GET') {
      if (m[2]) return json(res, 200, { transitions: [] })
      const found = issues.find((i) => i.key === m[1])
      return found ? json(res, 200, found) : json(res, 404, { errorMessages: ['Issue does not exist'] })
    }
    if (m && (req.method === 'PUT' || req.method === 'POST')) { res.writeHead(204); res.end(); return }
    json(res, 404, { errorMessages: ['no such route in the stand-in'] })
  })
  const relayPort = await listen(relay, host, o.relayPort ?? 0)
  const jiraPort = await listen(jira, host)
  return {
    relayUrl: `http://${host}:${relayPort}`,
    jiraUrl: `http://${host}:${jiraPort}`,
    loopback,
    sent: (id) => log.filter((s) => s.id === id).length,
    sends: () => [...log],
    addIssue: (key, summary) => { issues.push(issue(issues.length + 1, key, summary, new Date().toISOString())) },
    searchesSince: (t) => searches.filter((s) => s >= t).length,
    close: () => Promise.all([relay, jira].map((s) => new Promise<void>((r) => { s.closeAllConnections(); s.close(() => r()) }))).then(() => {}),
  }
}

/** The installed plugin's server code: everything it does, it does through `walnut`. */
const RELAY_SERVER = `
export async function activate(walnut) {
  const pending = new Map()
  const outcomes = {}
  const attempts = {}
  async function send(id, note) {
    const settings = await walnut.config.get()
    const token = await walnut.secrets.get('token')
    const r = await walnut.http.fetch(settings.service_url + '/send', {
      method: 'POST', sendId: id,
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token },
      body: JSON.stringify({ id, note }),
    })
    return r.status
  }
  let changes = 0
  walnut.config.onChange(() => { changes++ })
  // A run that asks for it (settings.beat): the plugin writes a heartbeat into its data dir on the machine that runs it,
  // so a check reads, on each machine, whether and when the plugin ran there (never two machines at once).
  const first = await walnut.config.get()
  const gen = Math.random().toString(36).slice(2, 10)
  const startedAt = Date.now()
  let beats = 0
  const beat = first && first.beat ? setInterval(() => {
    beats++
    walnut.storage.writeJson('beat.json', { pid: process.pid, gen, firstAt: startedAt, at: Date.now(), n: beats }).catch(() => {})
  }, 250) : null
  walnut.http.route('GET', '/whoami', async () => ({ json: { pid: process.pid } }))
  walnut.http.route('GET', '/settings', async () => ({ json: { settings: await walnut.config.get(), changes, pid: process.pid } }))
  walnut.http.route('POST', '/note', async (req) => {
    const { title } = await req.json()
    const task = await walnut.tasks.create({ title, project: 'Relay' })
    return { json: { id: task.id, pid: process.pid } }
  })
  walnut.http.route('POST', '/send', async (req) => {
    const { id } = await req.json()
    try {
      return { json: { ok: true, status: await send(id, 'asked'), pid: process.pid } }
    } catch (err) {
      return { status: 409, json: { ok: false, error: String(err && err.message || err) } }
    }
  })
  walnut.http.route('POST', '/queue', async (req) => {
    const { id, afterMs } = await req.json()
    pending.set(id, { notBefore: Date.now() + (afterMs || 0), errors: [], busy: false })
    return { json: { queued: id, pid: process.pid } }
  })
  walnut.http.route('GET', '/outbox', async () => ({ json: { pending: [...pending.keys()], outcomes, pid: process.pid } }))
  walnut.http.route('POST', '/rotate', async () => {
    await walnut.secrets.set('token', 'rotated-relay-token')
    return { json: { rotated: true, pid: process.pid } }
  })
  walnut.registry.op({
    name: 'whoami', title: 'Who runs Acme Relay', description: 'Says which process runs Acme Relay.',
    readonly: true, remote: 'allow', handler: async () => ({ pid: process.pid }),
  })
  const timer = setInterval(async () => {
    for (const [id, p] of pending) {
      if (p.busy || Date.now() < p.notBefore) continue
      p.busy = true
      try {
        outcomes[id] = { status: await send(id, 'queued'), errors: p.errors }
        pending.delete(id)
      } catch (err) {
        p.errors.push(String(err && err.message || err).slice(0, 400))
        // Where the machine that runs the plugin keeps what its queued sends tried (a check reads it there, however the link is).
        attempts[id] = { n: p.errors.length, last: p.errors[p.errors.length - 1], at: Date.now() }
        walnut.storage.writeJson('attempts.json', attempts).catch(() => {})
      } finally {
        p.busy = false
      }
    }
  }, 1000)
  return { dispose() { clearInterval(timer); if (beat) clearInterval(beat) } }
}
`

/** The relay plugin's files, by path under its folder (`<home>/plugins/acme-relay`): what a person installs on a machine by hand. */
export function relayCodeFiles(): Array<{ rel: string; content: string }> {
  return [
    { rel: 'manifest.json', content: JSON.stringify({ id: RELAY_ID, name: 'Acme Relay', version: '1.0.0', apiVersion: 1, engines: { walnut: '>=0.0.0' }, server: 'dist/server.mjs', configSchema: { type: 'object', properties: { service_url: { type: 'string', title: 'Service URL' }, greeting: { type: 'string', title: 'Greeting' }, beat: { type: 'boolean', title: 'Heartbeat' } } } }, null, 2) },
    { rel: 'dist/server.mjs', content: RELAY_SERVER },
  ]
}

/** The relay plugin's code in `<home>/plugins/acme-relay`. */
export function writeRelayCode(home: string): void {
  const code = path.join(home, 'plugins', RELAY_ID)
  for (const f of relayCodeFiles()) {
    fs.mkdirSync(path.dirname(path.join(code, f.rel)), { recursive: true })
    fs.writeFileSync(path.join(code, f.rel), f.content)
  }
}

/** Machine A's home before it boots: both plugins' settings in its config, their credentials, the relay's code and state. */
export function seedPluginHome(home: string, s: StandIns): void {
  const file = path.join(home, 'config.yaml')
  const doc = (YAML.parse(fs.readFileSync(file, 'utf8')) ?? {}) as Record<string, unknown>
  doc.plugins = {
    ...(doc.plugins as Record<string, unknown> | undefined),
    jira: { enabled: true, base_url: s.jiraUrl, project_key: 'ACME', project: JIRA_PROJECT, auth: { type: 'pat', token: 'fake-jira-token' }, sync_interval_ms: 5_000 },
    [RELAY_ID]: { enabled: true, service_url: s.relayUrl },
  }
  fs.writeFileSync(file, YAML.stringify(doc))
  fs.mkdirSync(path.join(home, 'secrets', 'plugins'), { recursive: true, mode: 0o700 })
  fs.writeFileSync(path.join(home, 'secrets', 'plugins', `${RELAY_ID}.json`), JSON.stringify({ token: 'fake-relay-token' }), { mode: 0o600 })
  writeRelayCode(home)
  fs.mkdirSync(path.join(home, 'plugin-data', RELAY_ID), { recursive: true })
  fs.writeFileSync(path.join(home, 'plugin-data', RELAY_ID, 'state.json'), JSON.stringify({ cursor: 'from-the-old-leader' }))
}

/** The parts of a home a placed plugin is read from, file by file: bytes, mode and modification time. */
export const PLUGIN_PARTS = ['config.yaml', 'secrets', 'plugins', 'plugin-data']

export function snapshotPluginParts(home: string): Record<string, string> {
  const out: Record<string, string> = {}
  const walk = (p: string) => {
    let st: fs.Stats
    try { st = fs.lstatSync(p) } catch { return }
    const rel = path.relative(home, p)
    if (st.isDirectory()) {
      out[`${rel}/`] = `${st.mode}:${st.mtimeMs}`
      for (const name of fs.readdirSync(p).sort()) walk(path.join(p, name))
    } else {
      out[rel] = `${st.mode}:${st.mtimeMs}:${st.isFile() ? fs.readFileSync(p).toString('base64') : 'link'}`
    }
  }
  for (const part of PLUGIN_PARTS) walk(path.join(home, part))
  return out
}

/** The entries of two snapshots that differ, for the check's words. */
export function snapshotDiff(a: Record<string, string>, b: Record<string, string>): string[] {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)])
  return [...keys].filter((k) => a[k] !== b[k]).sort()
}

/** The first value named `key` anywhere inside `v`. */
export function deepFind(v: unknown, key: string, depth = 0): unknown {
  if (!v || typeof v !== 'object' || depth > 8) return undefined
  if (Object.prototype.hasOwnProperty.call(v, key)) return (v as Record<string, unknown>)[key]
  for (const x of Object.values(v as Record<string, unknown>)) {
    const found = deepFind(x, key, depth + 1)
    if (found !== undefined) return found
  }
  return undefined
}

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

/** Polls `fn` until it answers something, or null at the deadline. */
export async function until<T>(fn: () => Promise<T | null | undefined | false>, timeoutMs: number, everyMs = 1_000): Promise<T | null> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const v = await fn().catch(() => null)
    if (v) return v as T
    if (Date.now() > deadline) return null
    await sleep(everyMs)
  }
}

export type BackendReport = Record<string, { state?: string; wroteSecret?: boolean; why?: string; own?: boolean }>

/** One request to the leader's server (a console world's B, a remote world's leader). */
export type LeaderApi = (method: string, path: string, body?: unknown) => Promise<{ status: number; json: any }>

/** What the leader's host-server view of `hostKey` says its replica runs (its last report), or null for none. */
export async function reportVia(api: LeaderApi, hostKey: string): Promise<BackendReport | null> {
  const r = await api('GET', '/api/host-servers')
  const host = ((r.json?.hosts ?? []) as Array<Record<string, unknown>>).find((h) => deepFind(h, 'hostKey') === hostKey || h.key === hostKey)
  const found = deepFind(host ?? r.json, 'pluginBackends')
  return found && typeof found === 'object' && !Array.isArray(found) && Object.keys(found).length ? found as BackendReport : null
}

/** The leader's lifecycle record of `id`: its state and why. */
export async function recordVia(api: LeaderApi, id: string): Promise<{ state?: string; reason?: string } | null> {
  const r = await api('GET', '/api/plugin-runtime')
  return ((r.json?.plugins ?? []) as Array<{ id: string; state?: string; reason?: string }>).find((p) => p.id === id) ?? null
}

/** What B's host-server view of `hostKey` says its replica runs (the console world's B leads). */
export const reportOn = (cw: ConsoleWorld, hostKey: string): Promise<BackendReport | null> => reportVia((m, p, b) => cw.api(cw.b, m, p, b), hostKey)

/** B's lifecycle record of `id`: its state and why. */
export const recordOnB = (cw: ConsoleWorld, id: string): Promise<{ state?: string; reason?: string } | null> => recordVia((m, p, b) => cw.api(cw.b, m, p, b), id)
