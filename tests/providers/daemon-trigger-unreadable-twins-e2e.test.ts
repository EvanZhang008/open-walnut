/**
 * A check that could not read its source, on the real daemon (trigger-unreadable-core.ts,
 * daemon-trigger-runs.ts): under a def whose server reads it (`takesUnreadable`), a run that says
 * `unreadable`, or a quiet run whose own log says a sign-in failed, goes up as an error with
 * `unreadable` (never counted: the daemon's own count stays 0), keeps the script's cursor, and the
 * host's state file never names the field; under a def without it the same run is the quiet run it
 * always was. trigger_test (triggers.test) says what an armed run would report.
 *
 *   test (server WS) <=trigger.checked {outcome: error, unreadable}= daemon <=stdout/stderr= check
 *
 * 2026-12-20: an expired sign-in left a dozen watches reporting "no change" for twelve hours.
 *
 * MACHINE SAFETY: HOME, the daemon dir and the state dir are temp paths under /tmp (a unix socket
 * path is at most 104 bytes on macOS); the only processes signalled are the daemons this file started.
 */
import { describe, it, expect, afterEach } from 'vitest'
import { WebSocket } from 'ws'
import { spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { guardedPath } from '../setup/exec-guard.js'
import { onDaemonEarlyExit } from '../helpers/daemon-early-exit.js'
import { testBun } from '../helpers/bun-runtime.js'

const ROOT = path.resolve(__dirname, '../..')
const BUN: string | undefined = testBun()
const STANDALONE = path.join(ROOT, 'src/providers/daemon-standalone.ts')
let root = ''

interface Daemon { proc: ChildProcess; ws: WebSocket; stateDir: string; events: Array<Record<string, any>> }
let daemon: Daemon | null = null
let rpcId = 1

function rpc(d: { ws: WebSocket }, cmd: Record<string, unknown>, timeoutMs = 40_000): Promise<Record<string, any>> {
  const id = rpcId++
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('rpc timeout: ' + String(cmd.cmd))), timeoutMs)
    const onMessage = (data: Buffer) => {
      let msg: Record<string, any>
      try { msg = JSON.parse(data.toString()) } catch { return }
      if (msg.id === id) { clearTimeout(timer); d.ws.off('message', onMessage); resolve(msg) }
    }
    d.ws.on('message', onMessage)
    d.ws.send(JSON.stringify({ id, ...cmd }))
  })
}

async function waitFor<T>(pick: () => T | undefined, ms = 30_000): Promise<T | undefined> {
  const until = Date.now() + ms
  while (Date.now() < until) {
    const hit = pick()
    if (hit !== undefined) return hit
    await new Promise((r) => setTimeout(r, 50))
  }
  return pick()
}

async function boot(): Promise<Daemon> {
  root = fs.realpathSync(fs.mkdtempSync('/tmp/wtu-'))
  const daemonDir = path.join(root, 'd')
  const stateDir = path.join(root, 'ts')
  const env: Record<string, string | undefined> = {
    ...process.env,
    SHELL: '/bin/sh',
    PATH: guardedPath([], '/usr/bin:/bin'),
    HOME: path.join(root, 'home'),
    CLAUDE_CONFIG_DIR: undefined,
    WALNUT_SESSION_ID: undefined,
    WALNUT_AGENT_SOCKET: undefined,
    WALNUT_DAEMON_DIR: daemonDir,
    WALNUT_TRIGGER_STATE_DIR: stateDir,
    WALNUT_STREAMS_DIR: path.join(root, 's'),
    WALNUT_LEGACY_STREAMS_DIR: path.join(root, 'no-legacy'),
    WALNUT_SPAWN_JOURNAL: path.join(root, 'home', 'spawn-journal.jsonl'),
  }
  delete env.VITEST; delete env.VITEST_MODE; delete env.VITEST_WORKER_ID; delete env.VITEST_POOL_ID
  const proc = spawn(BUN!, [STANDALONE, '--start'], { env, stdio: ['ignore', 'pipe', 'pipe'], cwd: ROOT })
  if (process.env.DEBUG_DAEMON) proc.stderr?.on('data', (b) => process.stderr.write(b.toString()))
  const port = await new Promise<number>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('daemon spawn timeout')), 60_000)
    proc.stdout?.on('data', (chunk) => {
      const m = chunk.toString().trim().match(/^\d+$/m)
      if (m) { clearTimeout(timer); resolve(parseInt(m[0], 10)) }
    })
    proc.on('error', (err) => { clearTimeout(timer); reject(err) })
    onDaemonEarlyExit(proc, { daemonDir }, (err) => { clearTimeout(timer); reject(err) })
  })
  const ws = await new Promise<WebSocket>((resolve, reject) => {
    const s = new WebSocket(`ws://127.0.0.1:${port}`)
    s.on('open', () => resolve(s))
    s.on('error', reject)
  })
  const events: Array<Record<string, any>> = []
  ws.on('message', (data: Buffer) => {
    let m: Record<string, any>
    try { m = JSON.parse(data.toString()) } catch { return }
    if (m.ev === 'trigger.checked' || m.ev === 'trigger.fired') events.push(m)
  })
  await rpc({ ws }, { cmd: 'hello', run: 'trigger-unreadable-test' })
  daemon = { proc, ws, stateDir, events }
  return daemon
}

afterEach(async () => {
  if (daemon) {
    try { daemon.ws.close() } catch { /* closed */ }
    if (daemon.proc.exitCode === null) {
      daemon.proc.kill('SIGKILL')
      await new Promise<void>((resolve) => { const t = setTimeout(resolve, 3000); daemon!.proc.once('exit', () => { clearTimeout(t); resolve() }) })
    }
  }
  daemon = null
  if (root) fs.rmSync(root, { recursive: true, force: true })
  root = ''
})

const ID = 'trg-blind-1'

describe.skipIf(!BUN)('a check that could not read, standalone daemon (bun)', () => {
  it('reports could not read under a def that takes it, and the old quiet run under one that does not', async () => {
    const d = await boot()
    const out = path.join(root, 'out.json')
    const err = path.join(root, 'err.txt')
    fs.writeFileSync(out, '{"fire": false}')
    fs.writeFileSync(err, '')
    const check = { run: `cat '${err}' >&2; cat '${out}'`, timeoutSeconds: 30 }
    const configure = async (takesUnreadable: boolean) => {
      const configured = await rpc(d, {
        cmd: 'triggers.configure',
        config: { version: 1, triggers: [{ id: ID, name: 'Review watch', everyMs: 3_600_000, check, ...(takesUnreadable ? { takesUnreadable: true } : {}) }] },
      })
      expect(configured.ok, JSON.stringify(configured)).toBe(true)
    }
    const settle = async () => {
      let n = -1
      while (n !== d.events.length) { n = d.events.length; await new Promise((r) => setTimeout(r, 800)) }
    }
    const run = async (line: string, stderr = ''): Promise<Record<string, any>> => {
      fs.writeFileSync(out, line)
      fs.writeFileSync(err, stderr)
      await settle()
      const from = d.events.length
      await rpc(d, { cmd: 'triggers.run', triggerId: ID }).catch(() => undefined)
      const ev = await waitFor(() => d.events.slice(from).find((e) => e.id === ID && !e.replay))
      expect(ev, `no event after triggers.run; events: ${JSON.stringify(d.events)}`).toBeDefined()
      return ev!
    }
    const stateFile = () => JSON.parse(fs.readFileSync(path.join(d.stateDir, fs.readdirSync(d.stateDir).find((f) => f.endsWith('.json'))!), 'utf8'))

    await configure(true)
    // The script says it.
    const said = await run('{"fire": false, "unreadable": "the review service answered 401", "state": {"cursor": "c2"}}')
    expect(said).toMatchObject({ ev: 'trigger.checked', outcome: 'error', unreadable: true, consecutiveErrors: 0, error: 'could not read: the review service answered 401' })
    const file = stateFile()
    expect(file.state).toEqual({ cursor: 'c2' })
    expect(file.consecutiveErrors).toBe(0)
    expect(JSON.stringify(file)).not.toContain('"unreadable"')
    // Five in a row and more: never counted on the host either.
    for (let i = 0; i < 6; i++) expect((await run('{"fire": false, "unreadable": true}')).consecutiveErrors).toBe(0)

    // A script that still swallows it: read from what it wrote on stderr.
    const swallowed = await run('{"fire": false}', 'the reviews API returned HTTP 401: Unauthenticated')
    expect(swallowed).toMatchObject({ outcome: 'error', unreadable: true })
    expect(swallowed.error).toContain('HTTP 401')
    // A plain quiet run is quiet.
    expect(await run('{"fire": false}')).toMatchObject({ outcome: 'quiet', reason: 'fire-false' })
    expect((await run('{"fire": false}')).unreadable).toBeUndefined()

    // What trigger_test shows for it, whatever the def says.
    const tested = await rpc(d, { cmd: 'triggers.test', check: { run: `echo 'token has expired' >&2; echo '{"fire": false}'`, timeoutSeconds: 30 } })
    expect(tested.ok, JSON.stringify(tested)).toBe(true)
    expect(JSON.stringify(tested)).toContain('could not read: token has expired')

    // An older server: the def without the field. The same run is quiet, as it always was.
    await configure(false)
    const old = await run('{"fire": false, "unreadable": "the review service answered 401"}', 'HTTP 401 Unauthenticated')
    expect(old).toMatchObject({ ev: 'trigger.checked', outcome: 'quiet', reason: 'fire-false' })
    expect(old.unreadable).toBeUndefined()
  }, 180_000)

  // The class guard of 2026-12-21: a check that swallows a refused read and prints a bare
  // fire:false (or fails) reads as could not read while a sign-in it names is out, with no word
  // from the script (trigger-sign-in-core.ts). One Slack watch said "no change" 257 times so.
  it('a silent check that reads through a signed-out sign-in reports could not read, with no change to the script', async () => {
    const d = await boot()
    const out = path.join(root, 'out.json')
    const exit = path.join(root, 'exit')
    fs.writeFileSync(out, '{"fire": false, "state": {"cursor": "c1"}}')
    fs.writeFileSync(exit, '0')
    // The script names its tool in a file the run line calls, never in the run line itself.
    const script = path.join(root, 'check.sh')
    fs.writeFileSync(script, `# reads the reviews with planted-login-tool\ncat '${out}'\nexit "$(cat '${exit}')"\n`)
    const signedIn = path.join(root, 'signed-in')
    const configure = async (probe: string) => {
      const signIns = [{ name: 'The planted sign-in', check: probe, uses: ['planted-login-tool'] }]
      const configured = await rpc(d, {
        cmd: 'triggers.configure',
        config: { version: 1, triggers: [
          { id: ID, name: 'Review watch', everyMs: 3_600_000, check: { run: `sh '${script}'`, timeoutSeconds: 30 }, takesUnreadable: true, signIns },
          { id: 'trg-other', name: 'Disk watch', everyMs: 3_600_000, check: { run: `cat '${out}'`, timeoutSeconds: 30 }, takesUnreadable: true, signIns },
        ] },
      })
      expect(configured.ok, JSON.stringify(configured)).toBe(true)
    }
    const settle = async () => {
      let n = -1
      while (n !== d.events.length) { n = d.events.length; await new Promise((r) => setTimeout(r, 800)) }
    }
    const run = async (id: string): Promise<Record<string, any>> => {
      await settle()
      const from = d.events.length
      await rpc(d, { cmd: 'triggers.run', triggerId: id }).catch(() => undefined)
      const ev = await waitFor(() => d.events.slice(from).find((e) => e.id === id && !e.replay))
      expect(ev, `no event after triggers.run; events: ${JSON.stringify(d.events)}`).toBeDefined()
      return ev!
    }

    // Signed in: a failing script is the script's strike, counted as always.
    fs.writeFileSync(signedIn, '')
    fs.writeFileSync(exit, '1')
    await configure(`test -f '${signedIn}' || false`)
    expect(await run(ID)).toMatchObject({ outcome: 'error', consecutiveErrors: 1 })
    expect((await run(ID)).unreadable).toBeUndefined()
    // Signed out: its failures are no strike, and the two it had stand (never wiped).
    fs.rmSync(signedIn)
    await configure(`test -f '${signedIn}' || exit 1`)
    expect(await run(ID)).toMatchObject({ outcome: 'error', unreadable: true, consecutiveErrors: 2 })
    fs.writeFileSync(exit, '0')

    // Signed out (the probe exits 1): the bare fire:false is could not read, and the cursor is kept.
    await configure(`test -f '${signedIn}'`)
    const blind = await run(ID)
    expect(blind).toMatchObject({ outcome: 'error', unreadable: true, consecutiveErrors: 0 })
    // A run that fires read something: it fires while signed out too.
    fs.writeFileSync(out, '{"fire": true, "items": [{"id": "c9", "title": "new comment"}]}')
    await settle()
    const fromFire = d.events.length
    await rpc(d, { cmd: 'triggers.run', triggerId: ID }).catch(() => undefined)
    expect(await waitFor(() => d.events.slice(fromFire).find((e) => e.id === ID && e.ev === 'trigger.fired'))).toBeDefined()
    fs.writeFileSync(out, '{"fire": false, "state": {"cursor": "c1"}}')
    expect(blind.error).toBe('could not read: The planted sign-in is signed out on this host, so this check read nothing')
    // A run that fails meanwhile is no strike either, five in a row and more.
    fs.writeFileSync(exit, '1')
    for (let i = 0; i < 6; i++) {
      const failed = await run(ID)
      expect(failed).toMatchObject({ outcome: 'error', unreadable: true })
      expect(failed.consecutiveErrors).toBeLessThan(5)
      expect(failed.error).toContain('its run failed')
    }
    fs.writeFileSync(exit, '0')
    // A check that names none of its words is quiet as before.
    expect(await run('trg-other')).toMatchObject({ outcome: 'quiet', reason: 'fire-false' })

    // Signed in (a probe that answers 0): the same run is quiet again.
    fs.writeFileSync(signedIn, '')
    await configure(`test -f '${signedIn}' && true`)
    const back = await run(ID)
    expect(back).toMatchObject({ outcome: 'quiet', reason: 'fire-false' })
    expect(back.unreadable).toBeUndefined()
    // A probe that cannot say (exit 2) changes nothing: quiet.
    await configure(`exit 2`)
    expect(await run(ID)).toMatchObject({ outcome: 'quiet', reason: 'fire-false' })
  }, 240_000)
})
