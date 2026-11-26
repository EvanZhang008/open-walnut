/**
 * The server half of ShareExtensionUITests (ios-native/WalnutUITests/ShareExtensionUITests.swift).
 *
 * A real Walnut server in a throwaway home, with the mock session daemon and the mock Claude
 * CLI, and one plain task ("Weekend groceries") to share to, behind a small proxy that records
 * every `POST /api/v1/quick/send` the Share extension or the app makes, answers
 * `POST /api/v1/stt/transcribe` itself (fixed words, so no speech engine runs and nothing on
 * this Mac listens or speaks), and can go offline for the share routes so a share is kept on
 * the phone and sent later by the app.
 *
 *   ./node_modules/.bin/tsx ios-native/tests/ui/share-server.ts <proxyPort> <outDir>
 *
 * Nothing here reaches a real Walnut: HOME, the data dir and the daemon dir are temp dirs, every
 * session runs the mock CLI through the mock daemon, port 3456 is refused, and the process ends
 * when its parent goes away or after SHARE_UI_MAX_MIN minutes (default 40).
 *
 * Control plane, under /__uitest/:
 *   GET  config            {token, taskId, taskTitle, words}
 *   GET  state             {sends: [...], stt: [...]} every share send and take seen
 *   POST offline?on=1|0    while on, the share routes (/quick/*) drop the connection
 *   GET  rows?session=&text=  how many user rows of that session's transcript hold the text,
 *                          and how many of those name an attached picture
 */
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'

const [portArg, outArg] = process.argv.slice(2)
const PROXY_PORT = Number(portArg)
if (!Number.isInteger(PROXY_PORT) || PROXY_PORT < 1024 || PROXY_PORT > 65535 || PROXY_PORT === 3456 || !outArg) {
  console.error('usage: share-server.ts <proxyPort: 1024-65535, never 3456> <outDir>')
  process.exit(2)
}
const OUT = path.resolve(outArg)
fs.mkdirSync(OUT, { recursive: true })

// The throwaway home, set BEFORE any server module is imported (send-once-server.ts says why).
const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-share-ui-'))
process.env.OPEN_WALNUT_HOME = tmpBase
process.env.WALNUT_DAEMON_DIR = path.join(tmpBase, 'daemon')
process.env.WALNUT_SPAWN_JOURNAL = path.join(tmpBase, 'spawn-journal.jsonl')
process.env.WALNUT_STREAMS_DIR = path.join(tmpBase, 'daemon-streams')
process.env.WALNUT_DISABLE_SEARCH = '1'
process.env.WALNUT_DISABLE_BACKGROUND_AI = '1'
process.env.WALNUT_LOCAL_CLAUDE_PROBE = '0'
process.env.HOME = tmpBase
process.env.USERPROFILE = tmpBase
const projects = path.join(tmpBase, '.claude', 'projects')
fs.mkdirSync(projects, { recursive: true })
process.env.MOCK_CLAUDE_TRANSCRIPT_DIR = projects
process.env.MOCK_CLAUDE_TURN_TRANSCRIPT_DIR = projects
process.argv.push('--_ephemeral-child')

const here = path.dirname(new URL(import.meta.url).pathname)
const repo = path.resolve(here, '../../..')
const MOCK_CLI = path.join(repo, 'tests/providers/mock-claude.mjs')

const { createMockDaemon } = await import('../../../tests/helpers/mock-daemon.js')
const { sessionRunner } = await import('../../../src/providers/claude-code-session.js')
const { startServer, stopServer, armGracefulSignalExit } = await import('../../../src/web/server.js')
const { createDevice } = await import('../../../src/core/device-auth.js')

const daemon = await createMockDaemon()
sessionRunner.setCliCommand(MOCK_CLI)
sessionRunner.setTestDaemonUrl(`ws://127.0.0.1:${daemon.port}`)
const api = await startServer({ port: 0, dev: true })
const address = api.address()
const API_PORT = typeof address === 'object' && address ? address.port : 0
if (!API_PORT) throw new Error('the server did not report its port')

const log = path.join(OUT, 'share-server.jsonl')
const note = (o: Record<string, unknown>): void => {
  fs.appendFileSync(log, JSON.stringify({ t: new Date().toISOString(), ...o }) + '\n')
}

const token = (await createDevice('share-ui-phone')).token
async function apiCall(method: string, p: string, body?: unknown): Promise<{ status: number; body: unknown }> {
  const res = await fetch(`http://127.0.0.1:${API_PORT}${p}`, {
    method,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  let parsed: unknown = null
  try { parsed = await res.json() } catch { /* keep null */ }
  return { status: res.status, body: parsed }
}

const TASK_TITLE = 'Weekend groceries'
const made = await apiCall('POST', '/api/v1/tasks', { title: TASK_TITLE, project: 'Home' })
const taskId = ((made.body as { task?: { id?: string }; id?: string } | null)?.task?.id
  ?? (made.body as { id?: string } | null)?.id) ?? ''
if (made.status >= 300 || !taskId) throw new Error(`could not seed the task: ${made.status} ${JSON.stringify(made.body)}`)

/** What the stand-in speech engine "heard". */
const WORDS = 'Please add oat milk and eggs to the list'

interface Send {
  n: number
  to: string
  text: string
  images: number
  userUuid: string
  resend: string | null
  status: number | null
  answer: Record<string, unknown> | null
  dropped: boolean
}
const sends: Send[] = []
const stt: Array<{ format: string; bytes: number }> = []
let offline = false

function readBody(req: http.IncomingMessage): Promise<Buffer> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = []
    req.on('data', (c: Buffer) => chunks.push(c))
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', () => resolve(Buffer.concat(chunks)))
  })
}

function json(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(body))
}

interface Row { role?: string; text?: string }
function rowsOf(body: unknown): Row[] {
  if (Array.isArray(body)) return body as Row[]
  const messages = (body as { messages?: unknown } | null)?.messages
  return Array.isArray(messages) ? messages as Row[] : []
}

async function control(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
  await readBody(req)
  switch (url.pathname) {
    case '/__uitest/config':
      return json(res, 200, { token, taskId, taskTitle: TASK_TITLE, words: WORDS })
    case '/__uitest/state':
      return json(res, 200, { sends, stt })
    case '/__uitest/offline':
      offline = url.searchParams.get('on') === '1'
      note({ offline })
      return json(res, 200, { offline })
    case '/__uitest/rows': {
      const session = url.searchParams.get('session') ?? ''
      const text = url.searchParams.get('text') ?? ''
      const read = await apiCall('GET', `/api/v1/sessions/${encodeURIComponent(session)}/transcript?fresh=1`)
      const rows = rowsOf(read.body).filter((r) => r.role === 'user' && typeof r.text === 'string' && r.text.includes(text))
      return json(res, 200, {
        status: read.status,
        user: rows.length,
        withPictures: rows.filter((r) => /\.(jpe?g|png)\b/i.test(r.text ?? '')).length,
      })
    }
    default:
      return json(res, 404, { error: 'unknown control' })
  }
}

function pass(req: http.IncomingMessage, res: http.ServerResponse, body?: Buffer, onAnswer?: (status: number, buf: Buffer) => void): void {
  const up = http.request({
    host: '127.0.0.1', port: API_PORT, method: req.method, path: req.url,
    headers: { ...req.headers, host: `127.0.0.1:${API_PORT}` },
  }, (upRes) => {
    if (!onAnswer) {
      res.writeHead(upRes.statusCode ?? 502, upRes.headers)
      upRes.pipe(res)
      return
    }
    const chunks: Buffer[] = []
    upRes.on('data', (c: Buffer) => chunks.push(c))
    upRes.on('end', () => {
      const buf = Buffer.concat(chunks)
      onAnswer(upRes.statusCode ?? 502, buf)
      res.writeHead(upRes.statusCode ?? 502, upRes.headers)
      res.end(buf)
    })
  })
  up.on('error', () => { if (!res.headersSent) res.writeHead(502); res.end() })
  res.on('close', () => up.destroy())
  if (body) up.end(body)
  else req.pipe(up)
}

const proxy = http.createServer((req, res) => {
  void (async () => {
    const url = new URL(req.url ?? '/', 'http://proxy')
    if (url.pathname.startsWith('/__uitest/')) return control(req, res, url)
    if (offline && url.pathname.startsWith('/api/v1/quick/')) {
      if (url.pathname === '/api/v1/quick/send') {
        const body = await readBody(req).catch(() => Buffer.alloc(0))
        const parsed = (() => { try { return JSON.parse(body.toString('utf8')) as Record<string, unknown> } catch { return {} } })()
        sends.push({
          n: sends.length + 1, to: String(parsed.to ?? ''), text: String(parsed.text ?? ''),
          images: Array.isArray(parsed.images) ? parsed.images.length : 0, userUuid: String(parsed.userUuid ?? ''),
          resend: typeof parsed.resend === 'string' ? parsed.resend : null, status: null, answer: null, dropped: true,
        })
      }
      note({ dropped: url.pathname })
      req.socket.destroy()
      return
    }
    if (req.method === 'POST' && url.pathname === '/api/v1/stt/transcribe') {
      const body = await readBody(req)
      const parsed = JSON.parse(body.toString('utf8') || '{}') as { audio?: string; format?: string }
      const bytes = parsed.audio ? Buffer.from(parsed.audio, 'base64').length : 0
      stt.push({ format: parsed.format ?? '', bytes })
      note({ stt: { format: parsed.format, bytes } })
      return json(res, 200, { text: bytes > 0 ? WORDS : '' })
    }
    if (req.method === 'POST' && url.pathname === '/api/v1/quick/send') {
      const body = await readBody(req)
      const parsed = (() => { try { return JSON.parse(body.toString('utf8')) as Record<string, unknown> } catch { return {} } })()
      const send: Send = {
        n: sends.length + 1, to: String(parsed.to ?? ''), text: String(parsed.text ?? ''),
        images: Array.isArray(parsed.images) ? parsed.images.length : 0, userUuid: String(parsed.userUuid ?? ''),
        resend: typeof parsed.resend === 'string' ? parsed.resend : null, status: null, answer: null, dropped: false,
      }
      sends.push(send)
      return pass(req, res, body, (status, buf) => {
        send.status = status
        try { send.answer = JSON.parse(buf.toString('utf8')) as Record<string, unknown> } catch { send.answer = null }
        note({ send })
      })
    }
    pass(req, res)
  })().catch((err: unknown) => {
    note({ proxyError: String(err) })
    if (!res.headersSent) json(res, 500, { error: 'proxy' })
  })
})
await new Promise<void>((resolve, reject) => {
  proxy.once('error', reject)
  proxy.listen(PROXY_PORT, '127.0.0.1', () => resolve())
})

let stopping = false
async function shutdown(why: string): Promise<void> {
  if (stopping) return
  stopping = true
  note({ shutdown: why })
  proxy.close()
  const teardown = (async () => {
    sessionRunner.setTestDaemonUrl(undefined)
    await stopServer()
    await daemon.stop().catch(() => {})
    const { localDaemon } = await import('../../../src/providers/local-daemon.js')
    await localDaemon.stopIfIsolated()
  })()
  await Promise.race([teardown.catch(() => {}), new Promise((r) => setTimeout(r, 10_000))])
  fs.rmSync(tmpBase, { recursive: true, force: true, maxRetries: 3 })
  process.exit(0)
}
process.on('SIGINT', () => void shutdown('SIGINT'))
process.on('SIGTERM', () => void shutdown('SIGTERM'))
process.on('exit', () => {
  try { fs.rmSync(tmpBase, { recursive: true, force: true, maxRetries: 3 }) } catch { /* best effort */ }
})
armGracefulSignalExit()
const parent = process.ppid
const maxMs = Number(process.env.SHARE_UI_MAX_MIN ?? 40) * 60_000
const startedAt = Date.now()
setInterval(() => {
  let parentAlive = process.ppid === parent
  try { process.kill(parent, 0) } catch { parentAlive = false }
  if (!parentAlive) void shutdown('parent gone')
  else if (Date.now() - startedAt > maxMs) void shutdown('lifetime')
}, 2_000).unref()

fs.writeFileSync(path.join(OUT, 'ready.json'), JSON.stringify({ server: `http://127.0.0.1:${PROXY_PORT}`, token, taskId }))
note({ ready: true, proxyPort: PROXY_PORT, apiPort: API_PORT, home: tmpBase, taskId })
console.log(`share UI harness ready on http://127.0.0.1:${PROXY_PORT}`)
