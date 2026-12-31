/**
 * Walnut starts, and a session answers, on a machine whose temp dir takes no write.
 *
 * 2026-12-30: a released 0.6.53 ended at its start when /tmp/open-walnut could not be made or
 * written: once in the logger's mkdir, once in initDirectories' mkdir of a streams dir nothing in
 * the start reads. Each was one line that wrote to the temp dir and let the error through, so this
 * guards the class, not those two: a real server process (`cli.ts web`, no WALNUT_DAEMON_DIR, as a
 * person starts it) runs with every write under the temp dir refused, and must serve, keep its
 * files in the home dir, start a session and get its answer. A new start step that needs the temp
 * dir fails here, with the refused path in the message.
 *
 * The process manager has starts of its own (by hand, as the login service, with no HOME), and each
 * chose the temp dir by another line than the server's: every one of them is run the same way. Root,
 * whom no refused write stops here, is in tests/lib/daemon-dir.test.ts.
 *
 * MACHINE SAFETY: the preload (tests/helpers/no-temp-preload.ts) hides /tmp/open-walnut* and refuses
 * every write there. HOME and all the data are in one temp root of the test's. The only
 * processes signalled are the ones this test spawned.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { guardedPath } from '../setup/exec-guard.js'
import { NO_TEMP_PRELOAD } from '../helpers/no-temp-preload.js'

const REPO = path.resolve(__dirname, '../..')
const MOCK_CLI = path.join(REPO, 'tests/providers/mock-claude.mjs')
const BUN = process.versions.bun ? process.execPath : null
const asRoot = typeof process.getuid === 'function' && process.getuid() === 0

const DAEMON = path.join(REPO, 'src/providers/daemon-standalone.ts')

/** A root of the test's own: a home with the mock CLI, a project, and the preload. */
function makeRoot(): string {
  // Under /tmp itself, short: the home dir's socket paths must fit, as on a real machine.
  const dir = fs.mkdtempSync('/tmp/wnt-')
  const bin = path.join(dir, 'home', '.local', 'bin')
  fs.mkdirSync(bin, { recursive: true })
  fs.mkdirSync(path.join(dir, 'project'))
  fs.writeFileSync(path.join(bin, 'claude'), `#!/bin/sh\nexec "${BUN}" "${MOCK_CLI}" "$@"\n`, { mode: 0o755 })
  fs.writeFileSync(path.join(dir, 'no-temp.cjs'), NO_TEMP_PRELOAD)
  return dir
}

const envOf = (dir: string): Record<string, string> => ({
  PATH: guardedPath([path.join(dir, 'home', '.local', 'bin')], '/usr/local/bin:/usr/bin:/bin'), HOME: path.join(dir, 'home'),
  USER: 'me', LANG: 'en_US.UTF-8', SHELL: '/bin/sh', TMPDIR: '/tmp',
  WALNUT_NO_AUTO_UPDATE: '1', WALNUT_NET_NO_DOWNLOAD: '1', AWS_EC2_METADATA_DISABLED: 'true',
  NO_TEMP_KEEP: dir, NO_TEMP_DENIED: path.join(dir, 'denied'),
})

async function stop(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return
  const gone = new Promise<void>((r) => { child.once('exit', () => r()) })
  child.kill('SIGTERM')
  await Promise.race([gone, new Promise((r) => setTimeout(r, 15_000))])
  if (child.exitCode === null && child.signalCode === null) { child.kill('SIGKILL'); await gone }
}

let root = ''
let home = ''
let port = 0
let server: ChildProcess | null = null
let output = ''

const refused = (): string[] => { try { return fs.readFileSync(path.join(root, 'denied'), 'utf8').split('\n').filter(Boolean) } catch { return [] } }
const ended = (): boolean => !!server && (server.exitCode !== null || server.signalCode !== null)

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = net.createServer()
    s.once('error', reject)
    s.listen(0, '127.0.0.1', () => { const p = (s.address() as net.AddressInfo).port; s.close(() => resolve(p)) })
  })
}

async function call(method: string, p: string, body?: unknown): Promise<{ status: number; text: string }> {
  const r = await fetch(`http://127.0.0.1:${port}${p}`, {
    method, headers: { connection: 'close', 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}),
  })
  return { status: r.status, text: await r.text() }
}

/** Asks until `ok` holds; when it never does, says what it waited for, what was refused and the server's last output. */
async function until(what: string, ms: number, ok: () => Promise<boolean>): Promise<void> {
  const end = Date.now() + ms
  while (Date.now() < end && !ended()) {
    if (await ok().catch(() => false)) return
    await new Promise((r) => setTimeout(r, 200))
  }
  throw new Error(`${ended() ? 'the server ended while waiting for' : 'never happened'}: ${what}\nrefused: ${refused().join(', ')}\n${output.slice(-3000)}`)
}

describe.skipIf(!BUN || asRoot || process.platform !== 'linux')('a machine whose temp dir takes no write', () => {
  beforeAll(async () => {
    root = makeRoot()
    home = path.join(root, 'home')
    port = await freePort()
    server = spawn(BUN!, ['--preload', path.join(root, 'no-temp.cjs'), path.join(REPO, 'src/cli.ts'), 'web', '--port', String(port)], {
      cwd: root, stdio: ['ignore', 'pipe', 'pipe'], env: { ...envOf(root), OPEN_WALNUT_HOME: path.join(home, '.open-walnut') },
    })
    for (const s of [server.stdout!, server.stderr!]) s.on('data', (d: Buffer) => { output = (output + d.toString()).slice(-200_000) })
    await until('the server answers', 150_000, async () => (await call('GET', '/api/system/health')).status === 200)
  }, 160_000)

  afterAll(async () => {
    if (server) await stop(server)
    if (root) fs.rmSync(root, { recursive: true, force: true })
  }, 30_000)

  it('serves, with its logs and its process manager\'s files in the home dir', async () => {
    expect(refused()[0], 'the preload ran in the server').toBe('loaded')
    const files = path.join(home, '.cache', 'open-walnut')
    // The server writes its log out every few seconds, so the file may come after the process manager's.
    await until('today\'s log and the process manager\'s files are in the home dir', 60_000, async () => {
      const names = fs.readdirSync(files)
      return names.includes('daemon.home') && names.some((n) => /^daemon-d-.*\.log$/.test(n)) && names.some((n) => /^open-walnut-\d{4}-\d\d-\d\d\.log$/.test(n))
    })
  }, 70_000)

  it('starts a session, and the session answers', async () => {
    const started = await call('POST', '/api/v1/sessions', { cwd: path.join(root, 'project'), message: 'snapshot-clean-turn:answered without a temp dir' })
    const sid = (JSON.parse(started.text) as { sessionId?: string }).sessionId
    expect(sid, started.text).toBeTruthy()
    // What the mock CLI printed, as the server's own process manager caught it.
    const printed = path.join(home, '.open-walnut', 'tmp', 'streams', `${sid}.jsonl`)
    await until('the session answers', 60_000, async () => fs.readFileSync(printed, 'utf8').split('\n')
      .some((l) => l.includes('"type":"result"') && l.includes('answered without a temp dir')))
  }, 70_000)
})

describe.skipIf(!BUN || asRoot || process.platform !== 'linux')('the process manager started on its own there', () => {
  it.each([
    ['by hand', ['--start'], {}],
    ['by hand, with no HOME', ['--start'], { HOME: undefined }],
    ['as a login service that names no dir', ['--service'], { WALNUT_DAEMON_STATE_DIR: 'state' }],
    ['as a login service set up when its files were in /tmp', ['--service'], { WALNUT_DAEMON_STATE_DIR: 'state', WALNUT_DAEMON_DIR: '/tmp/open-walnut' }],
  ] as Array<[string, string[], Record<string, string | undefined>]>)('%s, it runs from the home dir', async (_how, args, extra) => {
    const dir = makeRoot()
    let said = ''
    const own = envOf(dir)
    const child = spawn(BUN!, ['--preload', path.join(dir, 'no-temp.cjs'), DAEMON, ...args], {
      cwd: dir, stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...own, NO_TEMP_HOME: own.HOME, ...extra, ...(extra.WALNUT_DAEMON_STATE_DIR ? { WALNUT_DAEMON_STATE_DIR: path.join(dir, 'state') } : {}) },
    })
    for (const s of [child.stdout!, child.stderr!]) s.on('data', (d: Buffer) => { said = (said + d.toString()).slice(-20_000) })
    try {
      const files = path.join(dir, 'home', '.cache', 'open-walnut')
      const up = (): boolean => ['daemon.port', 'agent-gateway.sock', 'bin/walnut'].every((n) => fs.existsSync(path.join(files, n)))
      const end = Date.now() + 60_000
      while (!up() && child.exitCode === null && Date.now() < end) await new Promise((r) => setTimeout(r, 200))
      expect(up(), said).toBe(true)
      expect(fs.readFileSync(path.join(files, 'daemon.pid'), 'utf8').trim()).toBe(String(child.pid))
    } finally {
      await stop(child)
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }, 90_000)
})
