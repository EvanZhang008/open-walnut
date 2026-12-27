/**
 * E2E: a host's own Walnut server updated by handover (experiment host_update_handover), through the real
 * service launcher, the real one-service entry (follower server and process manager in one process,
 * fixtures/one-service-runner.ts) and the update's own ask (daemon-service-cli.ts, service-launcher-control.ts).
 *
 * While the launcher switches from version 1 to version 2, a client of the process manager's door (what a
 * leader's link reaches) runs one command every 100 ms under an id of its own, sending the same id again when
 * the answer is a drain refusal or the socket went: each must have run exactly once. A longer run goes on
 * through the switch, each of its lines once. Every 10 ms the owners are sampled: the process manager's lock
 * and the follower's instance lock name one server at a time, and the new one takes them only once the old
 * one's process ended or holds no file of either home.
 *
 *   handover    the new version is loaded before the first refusal, and commands are refused for less time
 *               than the same update takes the plain way in the same run;
 *   put-back    a new version that dies right after the old one let go: the launcher starts the good version
 *               again, and a run that version had started, and a 55 s wait on it, go on as in a handover;
 *   fallback    a new version that cannot take over (HANDOVER_FAILED_EXIT) leaves the old one serving, is not
 *               refused by the launcher, and the update goes the plain way by itself.
 *
 * In each of them a stand-in walnut-net (fixtures/stand-in-walnut-net.ts), once started, runs on: its pid is the
 * same after every swap, for it carries the link the leader waits on.
 *
 * MACHINE SAFETY: one temp root per case (HOME, data, run, daemon and state dirs); the only processes signalled
 * are the launchers this test started and the services their pid files named.
 */
import { afterAll, describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { ownGroups, type OwnGroups } from '../helpers/own-process-group.js'
import { createCronSupervision, disableCronSupervision } from '../../src/providers/daemon-cron-supervision.js'
import { renderLauncherScript } from '../../src/providers/service-launcher-script.js'
import { askForHandover, createLauncherControl } from '../../src/providers/service-launcher-control.js'
import { requestDaemonServiceUpdate } from '../../src/providers/daemon-service-cli.js'
import { freePort, waitUntil } from '../helpers/handover-servers.js'
import { bunPath } from '../helpers/real-walnut.js'
import { guardedPath } from '../setup/exec-guard.js'

const REPO = path.resolve(import.meta.dirname, '../..')
const RUNNER = path.join(REPO, 'tests/providers/fixtures/one-service-runner.ts')
const NET = path.join(REPO, 'tests/providers/fixtures/stand-in-walnut-net.ts')
const LEADER = '/leader-of-test/walnut-home'

const roots: string[] = []
const launchers: Array<{ groups: OwnGroups; pid: number }> = []
const services = new Map<number, string>()
const identity = (pid: number): string => spawnSync('ps', ['-o', 'lstart=', '-o', 'command=', '-p', String(pid)], { encoding: 'utf8' }).stdout.trim()
const noteService = (pid: number) => { if (pid > 1 && !services.has(pid)) { const id = identity(pid); if (id) services.set(pid, id) } }
const alive = (pid: number): boolean => {
  if (!(pid > 1)) return false
  const st = spawnSync('ps', ['-o', 'stat=', '-p', String(pid)], { encoding: 'utf8' }).stdout.trim()
  return st !== '' && !st.startsWith('Z')
}
afterAll(async () => {
  for (const { groups, pid } of launchers) groups.signal(pid, 'SIGTERM')
  const until = Date.now() + 20_000
  while ([...services.keys()].some(alive) && Date.now() < until) await new Promise((r) => setTimeout(r, 100))
  for (const [pid, was] of services) if (alive(pid) && identity(pid) === was) { try { process.kill(pid, 'SIGKILL') } catch { /* gone */ } }
  for (const { groups, pid } of launchers) groups.signal(pid, 'SIGKILL')
  for (const r of roots) fs.rmSync(r, { recursive: true, force: true })
})

const read = (f: string): string => { try { return fs.readFileSync(f, 'utf8') } catch { return '' } }
const kv = (f: string): Record<string, string> => Object.fromEntries(read(f).split('\n').filter((l) => l.includes('=')).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]))

/** The files under `under` a process holds open (Linux /proc). */
function openFilesUnder(pid: number, under: string[]): string[] {
  const out: string[] = []
  let fds: string[] = []
  try { fds = fs.readdirSync(`/proc/${pid}/fd`) } catch { return [] }
  for (const fd of fds) {
    let target = ''
    try { target = fs.readlinkSync(`/proc/${pid}/fd/${fd}`) } catch { continue }
    if (under.some((u) => target.startsWith(u)) && !target.endsWith('.log')) out.push(target)
  }
  return out
}

async function world() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'huh-')))
  roots.push(root)
  const p = (n: string) => path.join(root, n)
  const home = p('home'), state = p('s'), daemonDir = p('d'), work = p('work')
  for (const d of [home, work, path.join(state, 'host-server'), path.join(state, 'launcher')]) fs.mkdirSync(d, { recursive: true, mode: 0o700 })
  const bun = fs.realpathSync(spawnSync('sh', ['-c', `command -v ${JSON.stringify(bunPath())}`], { encoding: 'utf8' }).stdout.trim() || bunPath())
  const port = await freePort()
  fs.writeFileSync(path.join(state, 'host-server', 'server-00112233aabbccdd.json'), JSON.stringify({
    token: crypto.randomBytes(32).toString('hex'),
    spec: {
      v: 1, home: LEADER, walnutId: 'w-test', command: bun, args: [], cwd: p('data'), log: p('follower.log'), port, settings: {},
      env: {
        OPEN_WALNUT_HOME: p('data'), WALNUT_DAEMON_DIR: p('run'), WALNUT_HOST_SERVER: '1', WALNUT_HOST_SERVER_PORT: String(port),
        WALNUT_LEADER_HOME: LEADER, WALNUT_WALNUT_ID: 'w-test', WALNUT_HOST_LABEL: 'test host', WALNUT_NO_AUTO_UPDATE: '1',
        WALNUT_ROLE: 'replica', WALNUT_PLACEMENT: 'host', WALNUT_HOST_KEY: 'test-host',
      },
    },
  }), { mode: 0o600 })
  // A host in use for months keeps a supervision record for every session it ever watched.
  const kept = path.join(state, 'supervision')
  fs.mkdirSync(kept, { mode: 0o700 })
  for (let i = 0; i < 1_500; i++) {
    const sid = `11111111-2222-4333-8444-${String(i).padStart(12, '0')}`
    const record = disableCronSupervision(createCronSupervision(sid, { cwd: work, args: ['claude', '-p'], mode: 'default', cliVersion: '2.1.258' }, 10), 20)
    fs.writeFileSync(path.join(kept, `${sid}.json`), JSON.stringify({ version: 1, record }), { mode: 0o600 })
  }
  // Both versions run this checkout; the mode names the program they are (bun).
  fs.writeFileSync(path.join(state, 'service-mode.json'), JSON.stringify({ v: 1, home: LEADER, exe: bun, handover: true }))
  const netBin = p('walnut-net'), netLog = p('net.log')
  fs.writeFileSync(netBin, `#!/bin/sh\nexec ${JSON.stringify(bun)} ${JSON.stringify(NET)} "$@"\n`, { mode: 0o755 })
  const version = (name: string, first = '') => {
    const run = p(`${name}.run`)
    const env: Record<string, string> = {
      HOME: home, WALNUT_HOME_OVERRIDE: home, SHELL: '/bin/sh', LANG: 'C', TMPDIR: os.tmpdir(),
      WALNUT_STREAMS_DIR: p('streams'), WALNUT_LEGACY_STREAMS_DIR: p('no-legacy'), WALNUT_SPAWN_JOURNAL: p('spawn-journal.jsonl'),
      WALNUT_JOURNAL_DIR: p('j'), WALNUT_TASK_DIR_ROOT: p('t'), WALNUT_NET_NO_DOWNLOAD: '1',
      WALNUT_NET_BIN: netBin, STAND_IN_NET_BIN: netBin, STAND_IN_NET_LOG: netLog,
      XDG_STATE_HOME: path.join(home, '.local/state'), XDG_CONFIG_HOME: path.join(home, '.config'), XDG_CACHE_HOME: path.join(home, '.cache'),
    }
    fs.writeFileSync(run, ['#!/bin/sh', first, ...Object.entries(env).map(([k, v]) => `export ${k}=${JSON.stringify(v)}`), `exec ${JSON.stringify(bun)} ${JSON.stringify(RUNNER)} --service`, ''].join('\n'), { mode: 0o700 })
    return run
  }
  const v1 = version('v1'), v2 = version('v2'), unfit = version('unfit', '[ -n "$WALNUT_HANDOVER_FROM" ] && exit 76'), dies = version('dies', 'export WALNUT_TEST_SERVICE_DIES_AT_GO=1')
  const self = path.join(state, 'walnut-launcher.sh')
  const PATH = guardedPath([], '/usr/bin:/bin')
  fs.writeFileSync(self, renderLauncherScript({ platform: 'linux', home, executable: v1, args: [], runtimeDir: daemonDir, stateDir: state, path: PATH }, { backend: 'cron', self }), { mode: 0o700 })
  const L = path.join(state, 'launcher')
  const groups = ownGroups(root)
  launchers.push({ groups, pid: groups.spawn('/bin/sh', [self], { stdio: 'ignore', detached: true, env: { HOME: home, PATH } }).pid! })
  // What a failure shows: the launcher's log and the services' own words, without the drain's refusals (hundreds here).
  const runLog = () => (fs.existsSync(p('run')) ? fs.readdirSync(p('run')) : []).filter((n) => n.endsWith('.log')).map((n) => read(path.join(p('run'), n))).join('\n')
  const logs = () => `${read(path.join(L, 'launcher.log'))}\n${`${read(path.join(state, 'daemon-service.err.log'))}\n${runLog()}`.split('\n').filter((l) => /handover|error|Error|WRN|walnut --service/.test(l) && !/shutting down|command error|handler threw|stack|away answer/.test(l)).slice(-40).map((l) => l.slice(0, 400)).join('\n')}`
  const ready = () => kv(path.join(L, 'ready'))
  const daemonLines = () => (fs.existsSync(daemonDir) ? fs.readdirSync(daemonDir) : []).filter((n) => /^daemon-.*\.log$/.test(n)).flatMap((n) => read(path.join(daemonDir, n)).split('\n'))
    .flatMap((l) => { try { return [JSON.parse(l) as Record<string, unknown>] } catch { return [] } })
  return { root, p, state, daemonDir, work, v1, v2, unfit, dies, netLog, L, logs, ready, daemonLines, control: createLauncherControl({ stateDir: state, backend: 'cron', buildOf: async () => null }) }
}
type World = Awaited<ReturnType<typeof world>>

const REFUSED = /shutting down; retry after reconnecting/

/** A client of the door, as a leader's link is: a socket that is dialled again when it goes, commands sent again under their own id. */
function doorClient(w: World) {
  let ws: WebSocket | null = null
  let next = 1
  const waiting = new Map<number, (m: Record<string, unknown> | null) => void>()
  const refusedAt: number[] = []
  const answeredAt: number[] = []
  /** When it was told the server goes for its update. */
  const toldAt: number[] = []
  const socket = async (): Promise<WebSocket | null> => {
    if (ws && ws.readyState === WebSocket.OPEN) return ws
    const port = Number(read(path.join(w.daemonDir, 'daemon.port')))
    if (!port) return null
    const s = new WebSocket(`ws://127.0.0.1:${port}`)
    const opened = await new Promise<boolean>((resolve) => { s.onopen = () => resolve(true); s.onerror = () => resolve(false); s.onclose = () => resolve(false) })
    if (!opened) return null
    s.onmessage = (m) => { const v = JSON.parse(String(m.data)) as Record<string, unknown>; if (v.ev === 'swap-ahead') toldAt.push(Date.now()); const done = waiting.get(v.id as number); if (done) { waiting.delete(v.id as number); done(v) } }
    s.onclose = () => { if (ws === s) ws = null; for (const [id, done] of [...waiting]) { waiting.delete(id); done(null) } }
    ws = s
    return s
  }
  /** One command to its answer, asked again on a refusal or a lost socket. */
  const call = async (cmd: Record<string, unknown>, ms = 90_000): Promise<Record<string, unknown>> => {
    for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 50))) {
      const s = await socket()
      if (!s) continue
      const id = next++
      const r = await new Promise<Record<string, unknown> | null>((resolve) => { waiting.set(id, resolve); try { s.send(JSON.stringify({ id, ...cmd })) } catch { waiting.delete(id); resolve(null) } })
      if (r && !REFUSED.test(String(r.error ?? ''))) { answeredAt.push(Date.now()); return r }
      if (r) refusedAt.push(Date.now())
    }
    throw new Error(`no answer to ${String(cmd.cmd)}\n${w.logs()}`)
  }
  return { call, refusedAt, answeredAt, toldAt, close: () => ws?.close() }
}

/** Who owns the host's locks, sampled every 10 ms. */
function ownerSampler(w: World, oldPid: number) {
  const problems = new Set<string>()
  let going = true
  const owned = [w.daemonDir, w.p('data')]
  const run = (async () => {
    while (going) {
      const pid = Number(read(path.join(w.daemonDir, 'daemon.pid')))
      let lock = 0
      try { lock = (JSON.parse(read(w.p('data/server.lock.json'))) as { pid: number }).pid } catch { /* between owners */ }
      for (const [what, owner] of [['process manager', pid], ['instance lock', lock]] as const) {
        if (!owner || owner === oldPid) continue
        noteService(owner)
        const held = openFilesUnder(oldPid, owned)
        if (held.length) problems.add(`${what} is ${owner}'s while ${oldPid} holds ${held.join(', ')}`)
      }
      await new Promise((r) => setTimeout(r, 10))
    }
  })()
  return { problems, stop: async () => { going = false; await run } }
}

/** One update while commands keep coming; answers how long they were refused. */
async function updateUnderLoad(w: World, exe: string, way: 'handover' | 'plain', outcome: 'committed' | 'rolledback' = 'committed') {
  const oldPid = Number(w.ready().pid)
  noteService(oldPid)
  const door = doorClient(w)
  if (!fs.existsSync(w.netLog)) expect(await door.call({ cmd: 'net.configure', relays: [], members: [] })).toMatchObject({ ok: true, running: true })
  const caller = { task: 'task-huh', host: 'devbox' }
  const tag = `${way}-${path.basename(exe, '.run')}`
  const marks = path.join(w.work, `${tag}.marks`), lines = path.join(w.work, `${tag}.lines`)
  const long = { jobId: `hx-long-${tag}`, taskId: 'task-huh' }
  expect(await door.call({ cmd: 'exec.run', ...long, command: `for i in $(seq 1 60); do echo line-$i >> ${lines}; sleep 0.5; done; echo long done`, cwd: '~', background: true, endGroup: true, detach: true, timeoutMs: 120_000, caller })).toMatchObject({ ok: true })
  const sent: string[] = []
  let going = true
  const inFlight: Array<Promise<unknown>> = []
  const sender = (async () => {
    while (going) {
      const mark = `m${sent.length + 1}`
      sent.push(mark)
      inFlight.push(door.call({ cmd: 'exec.run', jobId: `hx-${tag}-${mark}`, taskId: `task-${sent.length % 16}`, command: `echo ${mark} >> ${marks}`, cwd: '~', endGroup: true, detach: true, caller }))
      await new Promise((r) => setTimeout(r, 100))
    }
  })()
  // An agent waits for the long run, as one nearly always does: a poll that stays open into the swap.
  const poll = door.call({ cmd: 'exec.read', ...long, wait: 55_000 })
  await new Promise((r) => setTimeout(r, 1_000))
  const owners = ownerSampler(w, oldPid)
  const notes: string[] = []
  const id = await w.control.request(exe, false)
  const ask = (o: { handover?: boolean }) => requestDaemonServiceUpdate(w.daemonDir, w.state, { busyMs: 30_000, pauseMs: 100, ...o })
  const went = way === 'handover' ? await askForHandover(w.control, exe, id, ask, (t) => notes.push(t)) : { asked: await ask({}), id }
  if (!('answer' in went) || went.answer === undefined) await w.control.prepared(went.id)
  const answer = 'answer' in went && went.answer !== undefined ? went.answer : await w.control.wait(went.id)
  expect(answer?.outcome, `${answer?.reason}\n${w.logs()}`).toBe(outcome)
  expect(await waitUntil(() => !alive(oldPid), 30_000)).toBe(true)
  await new Promise((r) => setTimeout(r, 1_000))
  going = false
  await sender
  await Promise.all(inFlight)
  await owners.stop()
  expect(await waitUntil(() => { const pid = Number(w.ready().pid); return pid > 1 && pid !== oldPid && alive(pid) }, 60_000), w.logs()).toBe(true)
  const newPid = Number(w.ready().pid)
  noteService(newPid)
  expect(newPid).not.toBe(oldPid)
  // Every command ran once, whatever happened to its answer.
  const ran = read(marks).trim().split('\n')
  expect([...ran].sort()).toEqual([...sent].sort())
  expect([...owners.problems]).toEqual([])
  expect((await poll).ok).toBe(true)
  const done = await (async () => { for (;;) { const r = await door.call({ cmd: 'exec.read', ...long, wait: 5_000 }); if (r.running === false) return r } })()
  expect(done).toMatchObject({ ok: true, exitCode: 0 })
  expect(read(lines).trim().split('\n')).toEqual(Array.from({ length: 60 }, (_, i) => `line-${i + 1}`))
  // Told once, by the server that went, before its socket closed.
  expect(door.toldAt).toHaveLength(1)
  door.close()
  const started = w.daemonLines().filter((l) => l.msg === 'daemon started' && l.pid === newPid).at(-1)
  const first = Math.min(...door.refusedAt)
  const gapMs = door.refusedAt.length ? Math.min(...door.answeredAt.filter((t) => t > Math.max(...door.refusedAt))) - first : 0
  return { asked: went.asked, notes, gapMs, refusedMs: started?.refusedMs as number | undefined, bootSteps: started?.bootSteps, sent: sent.length }
}

describe.skipIf(process.platform !== 'linux')('a host\'s Walnut server updated by handover', () => {
  it('serves until the new version is loaded, runs every command once, and is away for less time than a plain update', async () => {
    const w = await world()
    expect(await waitUntil(() => w.ready().handover === '1', 180_000), w.logs()).toBe(true)
    const by = await updateUnderLoad(w, w.v2, 'handover')
    expect(by.asked, w.logs()).toBe('handover')
    expect(by.notes).toEqual([])
    expect(read(path.join(w.L, 'launcher.log'))).toMatch(/by a handover/)
    expect(await waitUntil(() => w.ready().handover === '1', 60_000), w.logs()).toBe(true)
    const plain = await updateUnderLoad(w, w.v1, 'plain')
    expect(plain.asked).toBe('prepared')
    console.log(`[gap] handover ${JSON.stringify(by)}\n[gap] plain ${JSON.stringify(plain)}`)
    expect(by.refusedMs, 'the start line says the span').toBeGreaterThan(0)
    expect(by.refusedMs!, JSON.stringify({ by, plain })).toBeLessThan(plain.refusedMs!)
    // One walnut-net all along, held by one server after the other.
    expect(read(w.netLog).trim().split('\n')).toEqual([expect.stringMatching(/^start:leased \d+$/)])
  }, 420_000)

  it('a new version that dies once the old one let go: the good one is back, its run and the wait on it go on', async () => {
    const w = await world()
    expect(await waitUntil(() => w.ready().handover === '1', 180_000), w.logs()).toBe(true)
    const r = await updateUnderLoad(w, w.dies, 'handover', 'rolledback')
    expect(r.asked).toBe('handover')
    const log = read(path.join(w.L, 'launcher.log'))
    expect(log).toMatch(/rolling back/)
    expect(log).toMatch(/the detached work goes on/)
    expect(kv(path.join(w.L, 'state')).current).toBe(w.v1)
    expect(read(w.netLog).trim().split('\n')).toEqual([expect.stringMatching(/^start:leased \d+$/)])
  }, 300_000)

  it('goes the plain way by itself when the new version cannot take over', async () => {
    const w = await world()
    expect(await waitUntil(() => w.ready().handover === '1', 180_000), w.logs()).toBe(true)
    const r = await updateUnderLoad(w, w.unfit, 'handover')
    expect(r.asked).toBe('prepared')
    expect(r.notes.join()).toMatch(/could not take over/)
    expect(read(path.join(w.L, 'launcher.log'))).toMatch(/serves on/)
    expect(fs.existsSync(path.join(w.L, 'bad'))).toBe(false)
  }, 300_000)
})
