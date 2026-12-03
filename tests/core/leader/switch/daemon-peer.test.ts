/**
 * The copy link of kind `daemon` (peer.ts DaemonPeer): what the old leader's server asks of the new
 * leader's machine over its link to that machine's daemon, with only existing capability-gated
 * commands. Against a fake link: the hello's missing capabilities are named, the files are atomic
 * writes under <standby_dir>/switch/, a read of a file not there is "none", a job start sent again is
 * taken as started, a dropped link is dialled again. Against a REAL daemon (the standalone twin): the
 * ticket's round trip, a batch of a real home through the real `walnut standby receive`, and the
 * target job started detached there with the other machine's home in its environment.
 *
 * MACHINE SAFETY: temp dirs only; the daemon is SIGKILLed at the end; no network beyond loopback.
 */
import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DAEMON_PEER_CAPABILITIES, DaemonPeer, peerFor, targetJobId } from '../../../../src/core/leader/switch/peer.js'
import { runFinalBatch } from '../../../../src/core/leader/switch/final-stop.js'
import { RemoteStandbyTarget, type DaemonLink } from '../../../../src/core/standby/remote-transport.js'
import { markLinkFailure } from '../../../../src/providers/link-failure.js'
import { DaemonConnection, disconnectAllDaemons, isPooledConnection, setPooledConnectionForTest } from '../../../../src/providers/daemon-connection.js'
import { finalMarkName, readSwitchFile, targetStateName, ticketName, writeSwitchFile } from '../../../../src/core/leader/switch/ticket.js'
import { standbyStatus } from '../../../../src/core/standby/index.js'
import { testBun } from '../../../helpers/bun-runtime.js'
import { never } from '../../../helpers/wall-clock-cures.js'
import { bootStandbyTwin, type StandbyTwin } from '../../standby/twin-link.js'

const BUN = testBun()
const ROOT = path.resolve(__dirname, '../../../..')
const CLI = [BUN ?? 'bun', path.join(ROOT, 'src/cli.ts')]

const tmp: string[] = []
let twin: StandbyTwin | null = null
afterEach(async () => {
  await twin?.stop()
  twin = null
  for (const d of tmp.splice(0)) {
    const open = (p: string) => { try { fs.chmodSync(p, 0o700); for (const e of fs.readdirSync(p, { withFileTypes: true })) if (e.isDirectory()) open(path.join(p, e.name)) } catch { /* gone */ } }
    open(d)
    fs.rmSync(d, { recursive: true, force: true })
  }
})
const dir = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'daemon-peer-')); tmp.push(d); return d }

const machine = (root: string) => ({ id: 'machine-b', home: path.join(root, 'b', 'home'), standbyDir: path.join(root, 'b', 'standby'), port: 1, env: { HOME: path.join(root, 'b') }, hostKey: 'dev-b' })

/** A fake daemon link: records every command, answers from `answer`. */
function fakeLink(caps: readonly string[], answer: (cmd: string, p: Record<string, unknown>) => Record<string, unknown> | Error): DaemonLink & { sent: Array<{ cmd: string; p: Record<string, unknown> }> } {
  const sent: Array<{ cmd: string; p: Record<string, unknown> }> = []
  return {
    sent,
    hasCapability: (n) => caps.includes(n),
    async send(cmd, p = {}) {
      sent.push({ cmd, p })
      const a = answer(cmd, p)
      if (a instanceof Error) throw a
      return a
    },
  }
}

function peerOver(link: () => Promise<DaemonLink>, root: string): DaemonPeer {
  const m = machine(root)
  const target = new RemoteStandbyTarget({ connect: link, dir: m.standbyDir, spoolDir: path.join(root, 'spool') })
  return new DaemonPeer(m, m.standbyDir, { host: 'dev-b', connect: link, home: path.join(root, 'a'), walnut: ['/opt/walnut'], linkWaitMs: 5_000, target })
}

describe('the copy link over a daemon, against a fake link', () => {
  it('a switch stop\'s teardown of every host link leaves the held copy link open; closing the peer closes it', async () => {
    const root = dir()
    const held = new DaemonConnection('dev-b', { hostname: 'dev-b' })
    // Up, as a held link is (the test dials nothing): a held link found down fails at once instead.
    Object.defineProperty(held, 'connected', { get: () => true })
    const other = new DaemonConnection('dev-c', { hostname: 'dev-c' })
    setPooledConnectionForTest('dev-b', held)
    setPooledConnectionForTest('dev-c', other)
    const disconnected = new Set<string>()
    for (const [c, k] of [[held, 'dev-b'], [other, 'dev-c']] as const) {
      const orig = c.disconnect.bind(c)
      c.disconnect = (o) => { disconnected.add(k); orig(o) }
    }
    const m = machine(root)
    let peer: DaemonPeer | null = null
    const target = new RemoteStandbyTarget({ connect: () => peer!.via(), dir: m.standbyDir, spoolDir: path.join(root, 'spool') })
    peer = new DaemonPeer(m, m.standbyDir, { host: 'dev-b', connect: async () => held, home: path.join(root, 'a'), target })
    try {
      await peer.hold()
      disconnectAllDaemons()
      // The pool let both go (nothing else of the stopping server finds them); only the other one was closed.
      expect(isPooledConnection(held)).toBe(false)
      expect([...disconnected]).toEqual(['dev-c'])
      // The batches and the files go over the held link, not a new dial.
      const sends: string[] = []
      held.send = (async (cmd: string) => { sends.push(cmd); return { ok: true } }) as never
      await (await peer.via()).send('fs.stat', {})
      expect(sends).toEqual(['fs.stat'])
      peer.close()
      expect([...disconnected].sort()).toEqual(['dev-b', 'dev-c'])
    } finally {
      setPooledConnectionForTest('dev-b', null)
      setPooledConnectionForTest('dev-c', null)
    }
  })

  it('a hold with no stop after it leaves the pooled link open when the peer closes', async () => {
    const root = dir()
    const conn = new DaemonConnection('dev-b', { hostname: 'dev-b' })
    setPooledConnectionForTest('dev-b', conn)
    let closed = false
    const orig = conn.disconnect.bind(conn)
    conn.disconnect = (o) => { closed = true; orig(o) }
    try {
      const p = peerOver(async () => conn, root)
      await p.hold()
      p.close()
      expect(closed).toBe(false)
      expect(isPooledConnection(conn)).toBe(true)
    } finally {
      setPooledConnectionForTest('dev-b', null)
    }
  })

  it('names every capability the daemon\'s hello lacks, and is ready with all of them', async () => {
    const root = dir()
    const some = fakeLink(['fs-write-part-v1', 'host-exec-v1'], () => ({ ok: true }))
    const r = await peerOver(async () => some, root).ready()
    expect(r).toMatch(/lacks host-script-v1, host-exec-group-v1, host-exec-detach-v1, fs-write-atomic-v1/)
    expect(await peerOver(async () => fakeLink(DAEMON_PEER_CAPABILITIES, () => ({ ok: true })), root).ready()).toBeNull()
    expect(await peerOver(async () => { throw new Error('no route') }, root).ready()).toMatch(/does not answer: no route/)
  })

  it('writes a switch file atomically under the standby folder there, and reads one back (none: null)', async () => {
    const root = dir()
    const files = new Map<string, string>()
    const link = fakeLink(DAEMON_PEER_CAPABILITIES, (cmd, p) => {
      if (cmd === 'fs.write') { files.set(String(p.path), Buffer.from(String(p.data), 'base64').toString('utf8')); return { ok: true, written: true } }
      if (cmd === 'fs.read') return files.has(String(p.path)) ? { ok: true, data: files.get(String(p.path)), encoding: 'utf-8' } : { ok: false, error: 'fs.read failed: no such file (ENOENT)' }
      return { ok: false, error: 'unknown' }
    })
    const peer = peerOver(async () => link, root)
    await peer.writeFile(ticketName('S1'), { v: 1, switchId: 'S1' })
    const w = link.sent.find((x) => x.cmd === 'fs.write')!
    expect(w.p).toMatchObject({ path: path.join(machine(root).standbyDir, 'switch', 'S1.json'), atomic: true, encoding: 'base64' })
    expect(await peer.readFile(ticketName('S1'))).toEqual({ v: 1, switchId: 'S1' })
    expect(await peer.readFile(finalMarkName('S1'))).toBeNull()
    // A cleared check report reads as none.
    await peer.writeFile('S1.check.json', null)
    expect(await peer.readFile('S1.check.json')).toBeNull()
  })

  it('starts the target job detached, with the other machine\'s env and home in front, once (a start sent again is taken)', async () => {
    const root = dir()
    let n = 0
    const link = fakeLink(DAEMON_PEER_CAPABILITIES, (cmd) => (cmd === 'exec.run' ? (n++ === 0 ? { ok: true, jobId: 'x' } : { ok: false, code: 'job_exists', error: 'job exists' })
      : cmd === 'exec.list' ? { ok: true, jobs: [{ jobId: 'hx-leader-switch-20261123T010203-abc123', running: true }] } : { ok: true }))
    const peer = peerOver(async () => link, root)
    expect(await peer.startTargetJob('20261123T010203-abc123', { check: false })).toEqual({ ok: true })
    expect(await peer.startTargetJob('20261123T010203-abc123', { check: false })).toEqual({ ok: true })
    const run = link.sent.find((x) => x.cmd === 'exec.run')!.p
    expect(run).toMatchObject({ jobId: 'hx-leader-switch-20261123T010203-abc123', background: true, endGroup: true, detach: true, caller: { task: 'leader-switch' } })
    const m = machine(root)
    expect(run.argv).toEqual(['env', `HOME=${m.env.HOME}`, `OPEN_WALNUT_HOME=${m.home}`, '/opt/walnut', 'leader', 'switch', '--job', 'target', '--switch', '20261123T010203-abc123', '--standby-dir', m.standbyDir])
    // A check gets an id of its own each time (a check asked again runs again).
    expect(targetJobId('S', true)).toMatch(/^hx-leader-switch-S-check-[0-9a-f]{6}$/)
    expect(targetJobId('S', true)).not.toBe(targetJobId('S', true))
    const refused = fakeLink(DAEMON_PEER_CAPABILITIES, () => ({ ok: false, code: 'bad_cwd', error: 'no such dir' }))
    expect(await peerOver(async () => refused, root).startTargetJob('S2', { check: true })).toEqual({ ok: false, why: expect.stringMatching(/exec.run on dev-b: no such dir/) })
  })

  it('a start that finds its job ended short of done runs it again under a fresh id; one ended at done is taken', async () => {
    const root = dir()
    const answerFor = (step: string, running = false) => {
      const link = fakeLink(DAEMON_PEER_CAPABILITIES, (cmd, p) => {
        if (cmd === 'exec.run') return p.jobId === 'hx-leader-switch-S3' ? { ok: false, code: 'job_exists', error: 'job exists' } : { ok: true, pid: 42 }
        if (cmd === 'exec.list') return { ok: true, jobs: [{ jobId: 'hx-other', running: true }, { jobId: 'hx-leader-switch-S3', running, exitCode: running ? null : 137 }] }
        if (cmd === 'fs.read') return { ok: true, data: JSON.stringify({ id: 'S3', step }) }
        return { ok: true }
      })
      return link
    }
    // Still running there: it is the job asked for, nothing starts again, and its output is never read.
    const running = answerFor('trial', true)
    expect(await peerOver(async () => running, root).startTargetJob('S3', { check: false })).toEqual({ ok: true })
    expect(running.sent.filter((x) => x.cmd === 'exec.run')).toHaveLength(1)
    expect(running.sent.some((x) => x.cmd === 'exec.read')).toBe(false)
    const killed = answerFor('trial')
    expect(await peerOver(async () => killed, root).startTargetJob('S3', { check: false })).toEqual({ ok: true, pid: 42 })
    const runs = killed.sent.filter((x) => x.cmd === 'exec.run').map((x) => String(x.p.jobId))
    expect(runs).toEqual(['hx-leader-switch-S3', expect.stringMatching(/^hx-leader-switch-S3-r[0-9a-f]{6}$/)])
    expect(killed.sent.find((x) => x.cmd === 'fs.read')!.p.path).toMatch(/S3\.state\.json$/)
    for (const step of ['done', 'rolled-back']) {
      const ended = answerFor(step)
      expect(await peerOver(async () => ended, root).startTargetJob('S3', { check: false })).toEqual({ ok: true })
      expect(ended.sent.filter((x) => x.cmd === 'exec.run')).toHaveLength(1)
    }
  })

  it('dials again when the link drops under a command, and stops once closed', async () => {
    const root = dir()
    let dials = 0
    const good = fakeLink(DAEMON_PEER_CAPABILITIES, () => ({ ok: true }))
    const peer = peerOver(async () => {
      dials++
      if (dials === 1) return { hasCapability: () => true, send: async () => { throw markLinkFailure(new Error('socket closed'), 'lost') } }
      return good
    }, root)
    await peer.writeFile('S3.final.json', { v: 1 })
    expect(dials).toBe(2)
    expect(good.sent.map((x) => x.cmd)).toEqual(['fs.write'])
    peer.close()
    await expect(peer.writeFile('S3.final.json', { v: 1 })).rejects.toThrow(/closed/)
  })
})

describe('the copy link held through a switch stop', () => {
  /** The peer as the server makes it (peerFor): the batches' target rides the peer's own link too. */
  async function heldPeer(root: string, connect: () => Promise<DaemonLink>): Promise<DaemonPeer> {
    const m = machine(root)
    const p = await peerFor({ to: m, standby: { dir: m.standbyDir, host: 'dev-b' }, home: path.join(root, 'a'), connect, linkWaitMs: 30_000 })
    return p as DaemonPeer
  }

  it('a held link that drops fails every command at once (no new link is dialled in a stop), the batches\' target too', async () => {
    const root = dir()
    let dials = 0
    let up = true
    const link = fakeLink(DAEMON_PEER_CAPABILITIES, () => (up ? { ok: true } : markLinkFailure(new Error('socket closed'), 'lost')))
    const peer = await heldPeer(root, async () => { dials++; return link })
    await peer.hold({ until: Date.now() + 60_000 })
    await peer.writeFile('S4.final.json', { v: 1 })
    up = false
    const before = link.sent.length
    await expect(peer.writeFile('S4.final.json', { v: 1 })).rejects.toThrow(/held for the switch stop dropped/)
    await expect(peer.verify()).rejects.toThrow(/held for the switch stop dropped/)
    // At once: the first went out once and was never sent again (no retry loop waits for a link), and the second
    // went out not at all (a link that says nothing of its state is lost for good on a loss under a command).
    expect(link.sent.length - before, 'one send, none retried').toBe(1)
    expect(dials).toBe(1)
    peer.close()
  })

  it('no command over the held link outlives the commit deadline: a slow answer is cut at it, and none starts after it', async () => {
    const root = dir()
    const timeouts: Array<number | undefined> = []
    const slow: DaemonLink = {
      hasCapability: () => true,
      send: async (_cmd, _p, timeoutMs) => {
        timeouts.push(timeoutMs)
        // No timeout given: the answer never comes, so only the deadline's cut lets the command end.
        if (timeoutMs === undefined) await never()
        await new Promise((r) => setTimeout(r, timeoutMs))
        throw markLinkFailure(new Error(`no answer within ${timeoutMs} ms`), 'no-answer')
      },
    }
    const peer = await heldPeer(root, async () => slow)
    const until = Date.now() + 400
    await peer.hold({ until })
    await expect(peer.writeFile('S5.final.json', { v: 1 })).rejects.toThrow(/dropped/)
    // Cut at the commit deadline: the wait it was given is at most what was left of it.
    expect(timeouts[0]).toBeLessThanOrEqual(400)
    await expect(peer.readFile('S5.final.json')).rejects.toThrow(/past its commit deadline/)
    expect(timeouts.length).toBe(1)
    peer.close()
  })

  /** A home of a few files, for a real batch (takeBatch) over the peer. */
  function smallHome(root: string): string {
    const home = path.join(root, 'a')
    fs.mkdirSync(path.join(home, 'notes'), { recursive: true })
    fs.writeFileSync(path.join(home, 'notes', 'n.md'), 'one\n')
    return home
  }

  it('a held link that dropped (the connection says so) ends the final batch at once, with that reason', async () => {
    const root = dir()
    let up = true
    const link = Object.assign(fakeLink(DAEMON_PEER_CAPABILITIES, () => ({ ok: true })), {})
    Object.defineProperty(link, 'connected', { get: () => up })
    const peer = await heldPeer(root, async () => link)
    await peer.hold({ until: Date.now() + 60_000 })
    expect(peer.lost()).toBeNull()
    up = false
    expect(peer.lost()).toMatch(/held for the switch stop dropped/)
    // At once, not at the deadline: the deadline is past the test's own timeout, so a loop that retried until it
    // never returns, and the reason (the link lost, not the window run out) and no batch at all name the path.
    const r = await runFinalBatch({ home: smallHome(root), peer, deadlineAt: Date.now() + 600_000, signal: new AbortController().signal })
    // Down before the first batch: no batch at all.
    expect(r).toEqual({ ok: false, why: expect.stringMatching(/can carry nothing more in this stop: the copy link held for the switch stop dropped/), batches: 0 })
    peer.close()
  }, 30_000)

  it('a held link lost under a command (no connected flag to read) stays lost: the final batch ends at once, and nothing more is sent', async () => {
    const root = dir()
    let lostNow = false
    const link = fakeLink(DAEMON_PEER_CAPABILITIES, () => (lostNow ? markLinkFailure(new Error('socket closed'), 'lost') : { ok: true }))
    const peer = await heldPeer(root, async () => link)
    await peer.hold({ until: Date.now() + 60_000 })
    lostNow = true
    // At once, not at the deadline: the deadline is past the test's own timeout, so a loop that retried the void
    // batch until it never returns, and the reason (the link lost) and the one batch name the path.
    const r = await runFinalBatch({ home: smallHome(root), peer, deadlineAt: Date.now() + 600_000, signal: new AbortController().signal })
    expect(r).toEqual({ ok: false, why: expect.stringMatching(/can carry nothing more in this stop: .*held for the switch stop dropped \(socket closed\)/), batches: 1 })
    const sent = link.sent.length
    await expect(peer.writeFile('S7.final.json', { v: 1 })).rejects.toThrow(/held for the switch stop dropped/)
    expect(link.sent.length).toBe(sent)
    peer.close()
  }, 30_000)

  it('a link that says it is up is judged by that: a loss under a command (its upload channel cut, which dials itself again) is no lost link', async () => {
    const root = dir()
    let cut = true
    const link = fakeLink(DAEMON_PEER_CAPABILITIES, () => {
      if (!cut) return { ok: true }
      cut = false
      return markLinkFailure(new Error('the upload channel to dev-b dropped while it waited; try again'), 'lost')
    })
    Object.defineProperty(link, 'connected', { get: () => true })
    const peer = await heldPeer(root, async () => link)
    await peer.hold({ until: Date.now() + 60_000 })
    await expect(peer.writeFile('S9.final.json', { v: 1 })).rejects.toThrow(/upload channel/)
    expect(peer.lost()).toBeNull()
    await peer.writeFile('S9.final.json', { v: 1 })
    peer.close()
  })

  it('a slow answer cut short (no answer in time) is no lost link: the next command still goes', async () => {
    const root = dir()
    let slow = true
    const link = fakeLink(DAEMON_PEER_CAPABILITIES, () => (slow ? markLinkFailure(new Error('no answer within 5 ms'), 'no-answer') : { ok: true }))
    const peer = await heldPeer(root, async () => link)
    await peer.hold({ until: Date.now() + 60_000 })
    await expect(peer.writeFile('S8.final.json', { v: 1 })).rejects.toThrow(/no answer within/)
    expect(peer.lost()).toBeNull()
    slow = false
    await peer.writeFile('S8.final.json', { v: 1 })
    peer.close()
    expect(peer.lost()).toMatch(/closed/)
  })

  it('unhold gives the link back: commands go over the pool\'s link again', async () => {
    const root = dir()
    let dials = 0
    const link = fakeLink(DAEMON_PEER_CAPABILITIES, () => ({ ok: true }))
    const peer = await heldPeer(root, async () => { dials++; return link })
    await peer.hold({ until: Date.now() + 60_000 })
    peer.unhold()
    await peer.writeFile('S6.final.json', { v: 1 })
    expect(dials).toBe(2)
    peer.close()
  })
})

describe.skipIf(!BUN)('the copy link over a REAL daemon (the standalone twin)', () => {
  it('carries a batch, the ticket and its read back, and starts the target job there with the other machine\'s home', async () => {
    const root = dir()
    twin = await bootStandbyTwin(path.join(root, 'twin'), BUN!)
    const m = machine(root)
    fs.mkdirSync(m.standbyDir, { recursive: true })
    const home = path.join(root, 'a')
    fs.mkdirSync(path.join(home, 'tasks'), { recursive: true })
    fs.writeFileSync(path.join(home, 'config.yaml'), 'experimental:\n  switchable_leader: true\n')
    fs.writeFileSync(path.join(home, 'tasks', 'note.md'), '# hello from A\n')
    const t = twin
    // The spool keeps none of this disk free for the test: its default (1% of the disk) refused the batch when
    // the shared host's disk ran low under a load run. The reserve itself is remote-transport.test.ts's.
    const peer = await peerFor({ to: m, standby: { dir: m.standbyDir, host: 'dev-b', walnut: CLI }, home, connect: async () => t.connect(), linkWaitMs: 30_000, spoolReserveBytes: 0 })
    if ('refused' in peer) throw new Error(peer.refused)
    expect(peer.kind).toBe('daemon')
    expect(await peer.ready()).toBeNull()
    const b = await peer.batch(home)
    expect(b.ok, b.ok ? '' : b.reason).toBe(true)
    expect(fs.readFileSync(path.join(m.standbyDir, 'copy', 'tasks', 'note.md'), 'utf8')).toBe('# hello from A\n')
    expect((await standbyStatus(m.standbyDir)).batch).toBe(1)
    expect(await peer.verify()).toEqual({ drift: 0 })
    await peer.writeFile(ticketName('S9'), { v: 1, switchId: 'S9' })
    expect(readSwitchFile(m.standbyDir, ticketName('S9'))).toEqual({ v: 1, switchId: 'S9' })
    expect(fs.statSync(path.join(m.standbyDir, 'switch', 'S9.json')).isFile()).toBe(true)
    expect(await peer.readFile(ticketName('S9'))).toEqual({ v: 1, switchId: 'S9' })
    expect(await peer.readFile(finalMarkName('S9'))).toBeNull()
    peer.close()
    // The job: a stand-in program that records what it was run with (the real one is the rehearsal's).
    const out = path.join(root, 'job.out')
    // What the daemon answered each exec.run (a start sent again must be its own refusal, job_exists, not a run).
    const runs: Array<{ ok: unknown; code: unknown }> = []
    const recorded = async (): Promise<DaemonLink> => {
      const c = await t.connect()
      return {
        hasCapability: (x: string) => c.hasCapability?.(x) ?? false,
        send: async (cmd, p, ms) => { const r = await c.send(cmd, p, ms); if (cmd === 'exec.run') runs.push({ ok: r.ok, code: r.code }); return r },
      }
    }
    const job = await peerFor({ to: m, standby: { dir: m.standbyDir, host: 'dev-b', walnut: ['/bin/sh', '-c', `printf '%s|%s' "$OPEN_WALNUT_HOME" "$*" > ${out}`, 'walnut'] }, home, connect: recorded })
    if ('refused' in job) throw new Error(job.refused)
    expect(await job.startTargetJob('S9', { check: false })).toMatchObject({ ok: true })
    const deadline = Date.now() + 30_000
    while (!fs.existsSync(out) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 200))
    expect(fs.readFileSync(out, 'utf8')).toBe(`${m.home}|leader switch --job target --switch S9 --standby-dir ${m.standbyDir}`)
    // Asked again (a resumed source job) once the job ended at done: the daemon knows the id, nothing runs twice.
    fs.rmSync(out)
    writeSwitchFile(m.standbyDir, targetStateName('S9'), { id: 'S9', step: 'done' })
    expect(await job.startTargetJob('S9', { check: false })).toEqual({ ok: true })
    // The daemon refused that start itself (the job id it knows): nothing was run, at any speed of this machine.
    expect(runs).toEqual([{ ok: true, code: undefined }, { ok: false, code: 'job_exists' }])
    expect(fs.existsSync(out)).toBe(false)
    // Asked again with the job ended short of done (its state at the trial): the same command again, under a fresh id.
    writeSwitchFile(m.standbyDir, targetStateName('S9'), { id: 'S9', step: 'trial' })
    expect(await job.startTargetJob('S9', { check: false })).toMatchObject({ ok: true })
    expect(runs.slice(2)).toEqual([{ ok: false, code: 'job_exists' }, { ok: true, code: undefined }])
    const again = Date.now() + 30_000
    while (!fs.existsSync(out) && Date.now() < again) await new Promise((r) => setTimeout(r, 200))
    expect(fs.readFileSync(out, 'utf8')).toBe(`${m.home}|leader switch --job target --switch S9 --standby-dir ${m.standbyDir}`)
    job.close()
  }, 180_000)
})
