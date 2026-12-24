/**
 * The session history archive on the daemon (transcript-archive.ts):
 * `transcript.archive` compresses an old session and leaves a live one, and
 * every file command a reader uses (fs.stat, fs.read, fs.readRange, fs.ls,
 * fs.find) answers the archived session's real content, byte for byte, out of
 * the archive, and brings nothing back to disk (a session only remote storage
 * holds is read into memory through the server, `history.read`).
 * `transcript.restore` and a start bring one back, and the capability is
 * advertised.
 *
 * MACHINE SAFETY: HOME, the Claude config dir and the daemon dirs are temp
 * paths; the only processes started and stopped are the daemons this file spawns.
 */
import { afterAll, describe, expect, it } from 'vitest'
import { WebSocket } from 'ws'
import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { guardedPath } from '../setup/exec-guard.js'
import { onDaemonEarlyExit } from '../helpers/daemon-early-exit.js'
import { startFakeS3, type FakeS3 } from '../helpers/fake-s3.js'

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-archive-twins-')))
const BUN = [process.env.BUN_INSTALL && path.join(process.env.BUN_INSTALL, 'bin/bun'), path.join(os.homedir(), '.bun/bin/bun'), '/opt/homebrew/bin/bun', '/usr/local/bin/bun']
  .find((p): p is string => !!p && fs.existsSync(p))
const STANDALONE = path.resolve(__dirname, '../../src/providers/daemon-standalone.ts')

interface Daemon { proc: ChildProcess; ws: WebSocket }
const daemons: Daemon[] = []
let rpcId = 1

/** `hoursAhead`: this daemon's clock runs that far ahead (a file made now has a ctime of now, which nothing sets back). */
async function boot(name: string, home: string, hoursAhead = 0): Promise<Daemon> {
  const env: Record<string, string | undefined> = {
    ...process.env,
    SHELL: '/bin/sh',
    PATH: guardedPath([], '/usr/bin:/bin'),
    HOME: home,
    WALNUT_HOME_OVERRIDE: home,
    CLAUDE_CONFIG_DIR: path.join(home, '.claude'),
    WALNUT_DAEMON_DIR: path.join(root, name, 'daemon'),
    WALNUT_STREAMS_DIR: path.join(root, name, 'streams'),
    WALNUT_LEGACY_STREAMS_DIR: path.join(root, name, 'no-legacy-streams'),
    WALNUT_SPAWN_JOURNAL: path.join(root, name, 'spawn-journal.jsonl'),
    WALNUT_DAEMON_PARENT_PID: String(process.pid),
  }
  const ahead = path.join(root, `ahead-${hoursAhead}.ts`)
  if (hoursAhead) fs.writeFileSync(ahead, `const real = Date.now.bind(Date); Date.now = () => real() + ${hoursAhead * 3_600_000}\n`)
  const proc = spawn(BUN!, [...(hoursAhead ? ['--preload', ahead] : []), STANDALONE, '--start'], { env, stdio: ['ignore', 'pipe', 'ignore'] })
  const port = await new Promise<number>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('daemon spawn timeout')), 60_000)
    let out = ''
    proc.stdout?.on('data', (chunk) => {
      out += chunk.toString()
      const m = out.match(/^(\d+)$/m)
      if (m) { clearTimeout(timer); resolve(parseInt(m[1], 10)) }
    })
    proc.on('error', (err) => { clearTimeout(timer); reject(err) })
    onDaemonEarlyExit(proc, { daemonDir: env.WALNUT_DAEMON_DIR }, (err) => { clearTimeout(timer); reject(err) })
  })
  const ws = await new Promise<WebSocket>((resolve, reject) => {
    const s = new WebSocket(`ws://127.0.0.1:${port}`)
    s.on('open', () => resolve(s))
    s.on('error', reject)
  })
  const d = { proc, ws }
  daemons.push(d)
  return d
}

function rpc(d: Daemon, cmd: Record<string, unknown>): Promise<Record<string, unknown>> {
  const id = rpcId++
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('rpc timeout: ' + String(cmd.cmd))), 60_000)
    const onMessage = (data: Buffer) => {
      let msg: Record<string, unknown>
      try { msg = JSON.parse(data.toString()) } catch { return }
      if (msg.id === id) { clearTimeout(timer); d.ws.off('message', onMessage); resolve(msg) }
    }
    d.ws.on('message', onMessage)
    d.ws.send(JSON.stringify({ id, ...cmd }))
  })
}

function writeSession(projectDir: string, sid: string): { main: string; agent: string } {
  const main = Array.from({ length: 400 }, (_, i) => JSON.stringify({ type: 'assistant', uuid: `u${i}`, message: { content: `line ${i} ${'x'.repeat(120)}` } }) + '\n').join('')
  const agent = Array.from({ length: 200 }, (_, i) => JSON.stringify({ type: 'assistant', uuid: `a${i}`, message: { content: `agent ${i} ${'y'.repeat(120)}` } }) + '\n').join('')
  const mainPath = path.join(projectDir, `${sid}.jsonl`)
  const agentPath = path.join(projectDir, sid, 'subagents', 'agent-a1.jsonl')
  fs.mkdirSync(path.dirname(agentPath), { recursive: true })
  fs.writeFileSync(mainPath, main)
  fs.writeFileSync(agentPath, agent)
  return { main, agent }
}

afterAll(async () => {
  for (const d of daemons) {
    try { d.ws.close() } catch { /* closed */ }
    if (d.proc.exitCode === null) {
      d.proc.kill('SIGTERM')
      await new Promise<void>((resolve) => {
        const t = setTimeout(() => { try { d.proc.kill('SIGKILL') } catch { /* gone */ } resolve() }, 10_000)
        d.proc.once('exit', () => { clearTimeout(t); resolve() })
      })
    }
  }
  fs.rmSync(root, { recursive: true, force: true })
}, 60_000)

describe.skipIf(!BUN)('session history archive: standalone daemon (bun)', () => {
  const slug = 'standalone'

  it('archives an old session, and every file command reads it back whole', async () => {
    const home = path.join(root, slug, 'home')
    const proj = path.join(home, '.claude', 'projects', '-work-marina')
    for (const sid of ['sid-a', 'sid-b', 'sid-c']) writeSession(proj, sid)
    const d = await boot(slug, home)
    const caps = (await rpc(d, { cmd: 'hello' })).capabilities as string[]
    expect(caps).toContain('transcript-archive-v1')
    expect(caps).toContain('host-cache-prune-v1')

    // Files made now have a ctime of now: a 1-day cutoff spares them, so nothing goes.
    expect(await rpc(d, { cmd: 'transcript.archive', olderThanDays: 1 })).toMatchObject({ ok: true, sessions: 0 })
    expect(await rpc(d, { cmd: 'transcript.archive', olderThanDays: 0 })).toMatchObject({ ok: false })
    expect(fs.existsSync(path.join(proj, 'sid-a.jsonl'))).toBe(true)
    const dry = await rpc(d, { cmd: 'transcript.archive', olderThanDays: 1, dryRun: true })
    expect(dry).toMatchObject({ ok: true, dryRun: true })
  }, 120_000)

  it('a pass compresses and checks in a lowest-priority process of the same program, gone when the pass ends', async () => {
    const name = slug + '-low'
    const home = path.join(root, name, 'home')
    const proj = path.join(home, '.claude', 'projects', '-work-marina')
    const { main } = writeSession(proj, 'sid-a')
    for (const sid of ['sid-b', 'sid-c', 'sid-d']) writeSession(proj, sid)
    const helpersOf = (d: Daemon) => execFileSync('ps', ['-A', '-o', 'ppid=', '-o', 'nice=', '-o', 'args='], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
      .split('\n').map((l) => l.trim().split(/\s+/)).filter((w) => w[0] === String(d.proc.pid) && w.includes('--archive-worker'))
    const pass = async (hoursAhead: number) => {
      const d = await boot(name, home, hoursAhead)
      const seen: string[][] = []
      let over = false
      const answer = rpc(d, { cmd: 'transcript.archive', olderThanDays: 1 }).finally(() => { over = true })
      while (!over) { seen.push(...helpersOf(d)); await new Promise((r) => setImmediate(r)) }
      const r = await answer
      await expect.poll(() => helpersOf(d), { timeout: 10_000 }).toEqual([])
      return { d, r, seen }
    }
    const first = await pass(72)
    expect(first.r).toMatchObject({ ok: true, sessions: 4, files: 8, failed: 0 })
    expect(first.seen.map((w) => w[1])).toContain('19')
    first.d.ws.close()
    const gone = new Promise((r) => first.d.proc.once('exit', r))
    first.d.proc.kill('SIGTERM')
    await gone
    // Two hours on, the second step checks every byte again, then the originals go.
    const second = await pass(74)
    expect(second.r).toMatchObject({ ok: true, finalized: 4, failed: 0, conflicts: 0 })
    expect(second.seen.length).toBeGreaterThan(0)
    expect(fs.readdirSync(proj).filter((n) => n.endsWith('.jsonl') || n.endsWith('.walnut-orig'))).toEqual([])
    expect(await rpc(second.d, { cmd: 'transcript.restore', sessionId: 'sid-a' })).toMatchObject({ ok: true })
    expect(fs.readFileSync(path.join(proj, 'sid-a.jsonl'), 'utf8')).toBe(main)
  }, 180_000)

  it('fs.stat, fs.read, fs.readRange, fs.ls and fs.find answer from the archive and restore nothing; transcript.restore restores', async () => {
    const home = path.join(root, slug + '-r', 'home')
    const proj = path.join(home, '.claude', 'projects', '-work-marina')
    const bodies: Record<string, { main: string; agent: string }> = {}
    for (const sid of ['s-stat', 's-read', 's-range', 's-ls', 's-find', 's-restore']) bodies[sid] = writeSession(proj, sid)
    // Archive them with the module the daemon bundles (the daemon's own pass needs a 60-day-old ctime).
    const { archiveTranscripts } = await import('../../src/providers/transcript-archive.js')
    const r = await archiveTranscripts([path.join(home, '.claude', 'projects')], { olderThanMs: 86_400_000, now: Date.now() + 2 * 86_400_000 })
    expect(r.sessions).toBe(6)
    // The second step: the originals set aside go, and only the `.gz` files and manifests are left.
    expect((await archiveTranscripts([path.dirname(proj)], { olderThanMs: 86_400_000, now: Date.now() + 2 * 86_400_000 })).finalized).toBe(6)
    const kept = () => fs.readdirSync(proj).filter((n) => n.endsWith('.jsonl') || n.endsWith('.jsonl.gz') || n.endsWith('.walnut-archive.json')).sort()
    const archivedOnly = kept()
    expect(archivedOnly.filter((n) => n.endsWith('.jsonl'))).toEqual([])
    const d = await boot(slug + '-r', home)

    const st = await rpc(d, { cmd: 'fs.stat', path: path.join(proj, 's-stat.jsonl') })
    expect(st.ok).toBe(true)
    expect(st.size).toBe(Buffer.byteLength(bodies['s-stat'].main))

    const rd = await rpc(d, { cmd: 'fs.read', path: path.join(proj, 's-read.jsonl'), encoding: 'utf-8' })
    expect(rd.ok).toBe(true)
    expect(rd.data).toBe(bodies['s-read'].main)

    const rr = await rpc(d, { cmd: 'fs.readRange', path: path.join(proj, 's-range.jsonl'), start: 50, length: 100 })
    expect(rr.ok).toBe(true)
    expect(Buffer.from(rr.data as string, 'base64').toString('utf8')).toBe(bodies['s-range'].main.slice(50, 150))
    expect(rr.fileSize).toBe(Buffer.byteLength(bodies['s-range'].main))

    const ls = await rpc(d, { cmd: 'fs.ls', path: path.join(proj, 's-ls', 'subagents') })
    expect(ls.ok).toBe(true)
    expect(JSON.stringify(ls)).toContain('agent-a1.jsonl')
    expect(JSON.stringify(ls)).not.toContain('agent-a1.jsonl.gz')
    const agent = await rpc(d, { cmd: 'fs.read', path: path.join(proj, 's-ls', 'subagents', 'agent-a1.jsonl'), encoding: 'utf-8' })
    expect(agent.data).toBe(bodies['s-ls'].agent)
    expect(fs.readdirSync(path.join(proj, 's-ls', 'subagents'))).toEqual(['agent-a1.jsonl.gz'])

    const found = await rpc(d, { cmd: 'fs.find', path: '~/.claude/projects', name: 's-find.jsonl', maxDepth: 3 })
    expect(found).toMatchObject({ ok: true, files: [path.join(proj, 's-find.jsonl')] })

    // Every read was answered, and the folder is as it was: nothing came back to disk.
    expect(kept()).toEqual(archivedOnly)

    expect(await rpc(d, { cmd: 'transcript.restore', sessionId: 's-restore' })).toMatchObject({ ok: true, path: path.join(proj, 's-restore.jsonl') })
    expect(fs.readFileSync(path.join(proj, 's-restore', 'subagents', 'agent-a1.jsonl'), 'utf8')).toBe(bodies['s-restore'].agent)
    expect(await rpc(d, { cmd: 'transcript.restore', sessionId: 'no-such' })).toMatchObject({ ok: true, path: null })

    // Only the session that `transcript.restore` was asked for came back, whole.
    expect(kept()).toEqual(archivedOnly.filter((n) => !n.startsWith('s-restore')).concat('s-restore.jsonl').sort())
  }, 120_000)

  it('a session kept in remote storage is read through its server (history.read) with nothing restored; a start asks history.fetch', async () => {
    const home = path.join(root, slug + '-s3', 'home')
    const proj = path.join(home, '.claude', 'projects', '-work-marina')
    const body = writeSession(proj, 's-remote')
    writeSession(proj, 's-alone')
    const found = writeSession(proj, 's-found')
    const { archiveTranscripts, setRemoteFetcher } = await import('../../src/providers/transcript-archive.js')
    const { offloadArchived, fetchRemoteArchive, readRemoteArchiveFile, OFFLOAD_KEEP_MS } = await import('../../src/providers/transcript-offload.js')
    const { remoteStore, resolveRemote } = await import('../../src/core/history-remote/store.js')
    const projects = [path.join(home, '.claude', 'projects')]
    const later = Date.now() + 400 * 86_400_000
    await archiveTranscripts(projects, { olderThanMs: 86_400_000, now: later })
    await archiveTranscripts(projects, { olderThanMs: 86_400_000, now: later })
    const keys = { id: process.env.AWS_ACCESS_KEY_ID, secret: process.env.AWS_SECRET_ACCESS_KEY }
    process.env.AWS_ACCESS_KEY_ID = 'AKIAFAKEFAKEFAKE'
    process.env.AWS_SECRET_ACCESS_KEY = 'fake-secret'
    const s3: FakeS3 = await startFakeS3('twins-history')
    try {
      const store = await remoteStore(resolveRemote({ enabled: true, bucket: s3.bucket, endpoint: s3.url, region: 'us-east-1' }))
      const tier = { olderThanMs: 180 * 86_400_000, keyPrefix: 'walnut-history/twin' }
      expect((await offloadArchived(projects, { ...tier, now: later, store })).uploaded).toBe(3)
      expect((await offloadArchived(projects, { ...tier, now: later + OFFLOAD_KEEP_MS, store })).offloaded).toBe(3)
      expect(fs.readdirSync(proj).filter((n) => n.endsWith('.gz'))).toEqual([])
      setRemoteFetcher(null)

      const d = await boot(slug + '-s3', home)
      await rpc(d, { cmd: 'hello' })
      // This test plays the daemon's server: it answers history.read (a read's bytes, into memory)
      // and history.fetch (a start's restore, to disk) the way the server does.
      const asked: unknown[] = []
      d.ws.on('message', (data: Buffer) => {
        let msg: { ev?: string; relayId?: number; capability?: string; payload?: { dir?: string; sessionId?: string; rel?: string; offset?: number; length?: number } }
        try { msg = JSON.parse(data.toString()) } catch { return }
        if (msg.ev !== 'gateway-request' || (msg.capability !== 'history.fetch' && msg.capability !== 'history.read')) return
        const p = msg.payload!
        asked.push({ capability: msg.capability, dir: p.dir, sessionId: p.sessionId, ...(p.rel ? { rel: p.rel } : {}) })
        const answer: Promise<Record<string, unknown>> = msg.capability === 'history.read'
          ? readRemoteArchiveFile(p.dir!, p.sessionId!, p.rel!, store, p.offset!, p.length!).then((bytes) => ({ data: bytes.toString('base64') }))
          : fetchRemoteArchive(p.dir!, p.sessionId!, store).then((files) => ({ files }))
        void answer.then(
          (result) => d.ws.send(JSON.stringify({ id: rpcId++, cmd: 'gateway-result', relayId: msg.relayId, result })),
          (e: Error) => d.ws.send(JSON.stringify({ id: rpcId++, cmd: 'gateway-result', relayId: msg.relayId, error: e.message, errorCode: 'internal' })),
        )
      })
      const onDisk = () => fs.readdirSync(proj).filter((n) => !n.endsWith('.walnut-archive.json') && fs.statSync(path.join(proj, n)).isFile())
      const rd = await rpc(d, { cmd: 'fs.read', path: path.join(proj, 's-remote.jsonl'), encoding: 'utf-8' })
      expect(rd.ok).toBe(true)
      expect(rd.data).toBe(body.main)
      const sub = await rpc(d, { cmd: 'fs.read', path: path.join(proj, 's-remote', 'subagents', 'agent-a1.jsonl'), encoding: 'utf-8' })
      expect(sub.data).toBe(body.agent)
      expect(asked).toEqual([
        { capability: 'history.read', dir: proj, sessionId: 's-remote', rel: 's-remote.jsonl' },
        { capability: 'history.read', dir: proj, sessionId: 's-remote', rel: path.join('s-remote', 'subagents', 'agent-a1.jsonl') },
      ])
      // Read into memory: no file came back, and the session is still only in remote storage.
      expect(onDisk()).toEqual([])
      expect(fs.readdirSync(path.join(proj, 's-remote', 'subagents'))).toEqual([])
      expect(fs.existsSync(path.join(proj, 's-remote.walnut-archive.json'))).toBe(true)

      // A find by id (cwd unknown): only the manifest is here, and it answers the transcript's path. Nothing is fetched.
      const f = await rpc(d, { cmd: 'fs.find', name: 's-found.jsonl' })
      expect(f.ok).toBe(true)
      expect(f.files).toEqual([path.join(proj, 's-found.jsonl')])
      const st = await rpc(d, { cmd: 'fs.stat', path: path.join(proj, 's-found.jsonl') })
      expect(st).toMatchObject({ ok: true, exists: true, size: Buffer.byteLength(found.main) })
      expect(asked).toHaveLength(2)
      expect(onDisk()).toEqual([])

      // Storage down: the read fails with its reason (never as a missing file) and the session stays as it was.
      s3.faults.failAll = true
      const down = await rpc(d, { cmd: 'fs.read', path: path.join(proj, 's-alone.jsonl'), encoding: 'utf-8' })
      expect(down.ok).toBe(false)
      expect(String(down.error)).toMatch(/remote storage/)
      expect(String(down.error)).not.toMatch(/ENOENT/)
      expect(fs.existsSync(path.join(proj, 's-alone.walnut-archive.json'))).toBe(true)
      expect(fs.readdirSync(proj).filter((n) => n.startsWith('s-alone') && (n.endsWith('.gz') || n.includes('walnut-tmp')))).toEqual([])

      // 2026-11-19: a start under its id (a resume the server took for never written) is refused
      // with the reason, and no CLI starts a new conversation where the old one belongs.
      const ran = path.join(root, slug + '-s3', 'ran')
      const started = await rpc(d, { cmd: 'start', sid: 's-alone', cwd: root, message: '', resume: false, args: ['/bin/sh', '-c', `touch ${JSON.stringify(ran)}`, 'sh', '--session-id', 's-alone'] })
      expect(started.ok).toBe(false)
      expect(JSON.stringify(started)).toMatch(/s-alone is kept in remote storage and could not be brought back/)
      expect(fs.existsSync(ran)).toBe(false)
      expect(fs.existsSync(path.join(proj, 's-alone.walnut-archive.json'))).toBe(true)
    } finally {
      await s3.close()
      if (keys.id === undefined) delete process.env.AWS_ACCESS_KEY_ID; else process.env.AWS_ACCESS_KEY_ID = keys.id
      if (keys.secret === undefined) delete process.env.AWS_SECRET_ACCESS_KEY; else process.env.AWS_SECRET_ACCESS_KEY = keys.secret
    }
  }, 120_000)

  // 2026-11-19: a session no record names (started before homes were recorded, or outside Walnut)
  // was never fetched once its server named its link: the daemon looked only for unnamed links.
  it('a session no record names is read through a server that named its Walnut', async () => {
    const home = path.join(root, slug + '-named', 'home')
    const proj = path.join(home, '.claude', 'projects', '-work-marina')
    const body = writeSession(proj, 's-old-import')
    const { archiveTranscripts, setRemoteFetcher } = await import('../../src/providers/transcript-archive.js')
    const { offloadArchived, readRemoteArchiveFile, OFFLOAD_KEEP_MS } = await import('../../src/providers/transcript-offload.js')
    const { remoteStore, resolveRemote } = await import('../../src/core/history-remote/store.js')
    const projects = [path.join(home, '.claude', 'projects')]
    const later = Date.now() + 400 * 86_400_000
    await archiveTranscripts(projects, { olderThanMs: 86_400_000, now: later })
    await archiveTranscripts(projects, { olderThanMs: 86_400_000, now: later })
    const keys = { id: process.env.AWS_ACCESS_KEY_ID, secret: process.env.AWS_SECRET_ACCESS_KEY }
    process.env.AWS_ACCESS_KEY_ID = 'AKIAFAKEFAKEFAKE'
    process.env.AWS_SECRET_ACCESS_KEY = 'fake-secret'
    const s3: FakeS3 = await startFakeS3('twins-history-named')
    try {
      const store = await remoteStore(resolveRemote({ enabled: true, bucket: s3.bucket, endpoint: s3.url, region: 'us-east-1' }))
      const tier = { olderThanMs: 180 * 86_400_000, keyPrefix: 'walnut-history/twin' }
      await offloadArchived(projects, { ...tier, now: later, store })
      expect((await offloadArchived(projects, { ...tier, now: later + OFFLOAD_KEEP_MS, store })).offloaded).toBe(1)
      setRemoteFetcher(null)

      const d = await boot(slug + '-named', home)
      // A server of today: names its run, binds, and names its Walnut.
      expect((await rpc(d, { cmd: 'hello', run: 'named-run-' + slug, binds: true })).ok).toBe(true)
      const walnutHome = path.join(root, slug + '-named', 'walnut-home')
      const walnutId = `w${crypto.createHash('sha1').update(walnutHome).digest('hex').slice(0, 12)}`
      const conf = await rpc(d, { cmd: 'leader.configure', home: walnutHome, walnutId, backup: false })
      expect(conf.ok, JSON.stringify(conf)).toBe(true)
      // Its Walnut keeps a bridge link here (a companion), so its sockets are a named Walnut's.
      expect((await rpc(d, { cmd: 'bridge.configure', home: walnutHome, enabled: false })).ok).toBe(true)
      const asked: unknown[] = []
      d.ws.on('message', (data: Buffer) => {
        let msg: { ev?: string; relayId?: number; capability?: string; payload?: { dir?: string; sessionId?: string; rel?: string; offset?: number; length?: number } }
        try { msg = JSON.parse(data.toString()) } catch { return }
        if (msg.ev !== 'gateway-request' || msg.capability !== 'history.read') return
        const p = msg.payload!
        asked.push({ dir: p.dir, sessionId: p.sessionId, rel: p.rel })
        void readRemoteArchiveFile(p.dir!, p.sessionId!, p.rel!, store, p.offset!, p.length!).then(
          (bytes) => d.ws.send(JSON.stringify({ id: rpcId++, cmd: 'gateway-result', relayId: msg.relayId, result: { data: bytes.toString('base64') } })),
          (e: Error) => d.ws.send(JSON.stringify({ id: rpcId++, cmd: 'gateway-result', relayId: msg.relayId, error: e.message, errorCode: 'internal' })),
        )
      })
      const rd = await rpc(d, { cmd: 'fs.read', path: path.join(proj, 's-old-import.jsonl'), encoding: 'utf-8' })
      expect(asked).toEqual([{ dir: proj, sessionId: 's-old-import', rel: 's-old-import.jsonl' }])
      expect(rd.ok).toBe(true)
      expect(rd.data).toBe(body.main)
    } finally {
      await s3.close()
      if (keys.id === undefined) delete process.env.AWS_ACCESS_KEY_ID; else process.env.AWS_ACCESS_KEY_ID = keys.id
      if (keys.secret === undefined) delete process.env.AWS_SECRET_ACCESS_KEY; else process.env.AWS_SECRET_ACCESS_KEY = keys.secret
    }
  }, 120_000)

  it('a fork of an archived session restores its source before the CLI starts', async () => {
    const home = path.join(root, slug + '-f', 'home')
    const proj = path.join(home, '.claude', 'projects', '-work-marina')
    const body = writeSession(proj, 'fork-parent')
    const { archiveTranscripts } = await import('../../src/providers/transcript-archive.js')
    expect((await archiveTranscripts([path.join(home, '.claude', 'projects')], { olderThanMs: 86_400_000, now: Date.now() + 2 * 86_400_000 })).sessions).toBe(1)
    const parent = path.join(proj, 'fork-parent.jsonl')
    const marker = path.join(root, slug + '-f', 'seen.json')
    // A stand-in CLI that only says what it found when it started.
    const fake = path.join(root, slug + '-f', 'fake-cli.cjs')
    fs.writeFileSync(fake, [
      "const fs = require('fs')",
      'const a = process.argv',
      `fs.writeFileSync(${JSON.stringify(marker)}, JSON.stringify({ plain: fs.existsSync(${JSON.stringify(parent)}) ? fs.readFileSync(${JSON.stringify(parent)}, 'utf8') : null, gz: fs.existsSync(${JSON.stringify(parent + '.gz')}) }))`,
      "console.log(JSON.stringify({ type: 'system', subtype: 'init', session_id: a[a.indexOf('--session-id') + 1] }))",
      'process.stdin.resume()',
    ].join('\n'))
    const d = await boot(slug + '-f', home)
    const sh = `exec ${JSON.stringify(process.execPath)} ${JSON.stringify(fake)} "$@"`
    const reply = await rpc(d, { cmd: 'start', sid: 'fork-child', cwd: root, message: '', resume: false, args: ['/bin/sh', '-c', sh, 'sh', '--resume', 'fork-parent', '--fork-session', '--session-id', 'fork-child'] })
    expect(reply.ok).toBe(true)
    for (let n = 0; n < 200 && !fs.existsSync(marker); n++) await new Promise((r) => setTimeout(r, 50))
    expect(JSON.parse(fs.readFileSync(marker, 'utf8'))).toEqual({ plain: body.main, gz: false })
    await rpc(d, { cmd: 'stop', sid: 'fork-child' })
  }, 120_000)
})
