/**
 * Rehearsal (b)'s driver without the other machine (scripts/leader-switch/real-world.ts): its ssh transport's
 * command lines and tunnels (no ssh runs: the ssh program is a stand-in that records its arguments), the agent
 * over the fake transport (a process here, the same channel), the other machine's scripts (real/*.sh) against
 * folders and processes of this computer, and the preflight's limits.
 *
 * The cleanup is the part that signals processes: every case here starts its own `sleep`s and checks by pid
 * which of them it ended; none outside the test's own folders is ever a candidate.
 */
import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { execFileSync, spawn, type ChildProcess, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { FakeTransport, forwardedHere, MAX_SOCKET_PATH, OncePerKey, SshTransport, shq, startForwardRelay, startRelay } from '../../scripts/leader-switch/transport.js'
import { AgentIO, LOCAL, ioAt, registerMachineRoot } from '../../scripts/leader-switch/machine-io.js'
import { judgeFacts, parseFacts, watchLocalAccess } from '../../scripts/leader-switch/real-world.js'
import { placesOutside } from '../../scripts/leader-switch/machine-ops.js'
import { keepDaemon } from '../../scripts/leader-switch/remote-world.js'
import { classifyProcs, compareSnapshots, judgeUpdate, judgeWritten, knownWrittenPatterns, newNamesOf, parseSnapshot, productionKeys, sortWritten, updateShapePatterns, UPDATE_BEGAN_REASON, type UpdateCtx } from '../../scripts/leader-switch/production-watch.js'

const REPO = path.resolve(import.meta.dirname, '../..')
const REAL = path.join(REPO, 'scripts', 'leader-switch', 'real')
const dirs: string[] = []
const procs: ChildProcess[] = []
const tmp = (name: string) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), `rb-${name}-`)); dirs.push(d); return d }
afterEach(() => {
  for (const p of procs.splice(0)) { if (p.pid && p.exitCode === null && p.signalCode === null) try { process.kill(p.pid, 'SIGKILL') } catch { /* gone */ } }
  for (const d of dirs.splice(0)) { try { execFileSync('chmod', ['-R', 'u+w', d]) } catch { /* gone */ } fs.rmSync(d, { recursive: true, force: true }) }
})
const alive = (pid: number) => { try { process.kill(pid, 0); return true } catch { return false } }
/** A pid's start tick (/proc/<pid>/stat field 22), or null. */
const tickOf = (pid: number): number | null => { try { const s = fs.readFileSync(`/proc/${pid}/stat`, 'utf8'); return Number(s.slice(s.lastIndexOf(')') + 2).split(' ')[19]) } catch { return null } }
/** A child of this test ended (a signalled one stays a zombie until it is reaped: kill 0 still finds it). */
const ended = (p: ChildProcess) => p.exitCode !== null || p.signalCode !== null
const sh = (file: string, args: string[]) => {
  try { return { code: 0, out: execFileSync('/bin/sh', [path.join(REAL, file), ...args], { encoding: 'utf8', cwd: '/' }) } } catch (err) { const e = err as { status: number; stdout: string }; return { code: e.status, out: e.stdout } }
}
/** A `sleep` started in `cwd` (its own process, not a child of a shell that stays). */
function sleeper(cwd: string, argv0?: string): ChildProcess {
  const p = spawn(argv0 ?? 'sleep', ['300'], { cwd, stdio: 'ignore', detached: true })
  procs.push(p)
  return p
}
async function until(f: () => boolean, ms = 10_000): Promise<void> {
  const end = Date.now() + ms
  while (!f()) { if (Date.now() > end) throw new Error('timed out'); await new Promise((r) => setTimeout(r, 50)) }
}

describe('the preflight limits (real-world.ts judgeFacts)', () => {
  const ok = { nproc: '8', load1: '2.5', mem_avail_kb: String(8 * 1024 * 1024), disk_avail_kb: String(200 * 1024 * 1024), root_exists: 'no' }
  it('allows a small run and a 20 GB one when every limit is met', () => {
    expect(judgeFacts(ok, 0)).toMatchObject({ refused: null, smallOnly: null })
    expect(judgeFacts(ok, 20)).toMatchObject({ refused: null, smallOnly: null, needGib: 3 * (3 + 40) })
  })
  it('refuses a load at or above the core count, too little memory or disk for the small run, and a root that exists', () => {
    expect(judgeFacts({ ...ok, load1: '8.00' }, 0).refused).toMatch(/load 8.00 is not below its 8 cores/)
    expect(judgeFacts({ ...ok, mem_avail_kb: String(2 * 1024 * 1024) }, 0).refused).toMatch(/memory/)
    expect(judgeFacts({ ...ok, disk_avail_kb: String(8 * 1024 * 1024) }, 0).refused).toMatch(/disk/)
    expect(judgeFacts({ ...ok, root_exists: 'yes' }, 0).refused).toMatch(/root exists/)
    expect(judgeFacts({ ...ok, load1: 'x' }, 0).refused).not.toBeNull()
  })
  it('cuts a 20 GB run to the small-data scenarios when only its disk is short, and says so', () => {
    const j = judgeFacts({ ...ok, disk_avail_kb: String(60 * 1024 * 1024) }, 20)
    expect(j.refused).toBeNull()
    expect(j.smallOnly).toMatch(/no filler, small-data scenarios only/)
  })
  it('reads preflight.sh as key=value lines, and snapshot.sh as one process a line', () => {
    expect(parseFacts('a=1\nb=x=y\n\njunk\n')).toEqual({ a: '1', b: 'x=y' })
    expect(parseSnapshot('10 99 5,1 /usr/bin/bun service bun x.ts\n11 100 - - turn claude -p\nnot a line\n')).toEqual([
      { pid: 10, tick: '99', chain: [5, 1], program: '/usr/bin/bun', kind: 'service', cmd: 'bun x.ts' },
      { pid: 11, tick: '100', chain: [], program: '', kind: 'turn', cmd: 'claude -p' },
    ])
  })
})

describe('the production process classes (real-world.ts classifyProcs, compareSnapshots)', () => {
  // box-one's shape: the production daemon from its version dir, its boot script, walnut-net, and the daemon's own children.
  const V = '/home/u/.open-walnut/daemon/versions/abc123'
  const base = [
    `100 5000 1 /usr/bin/bash service /bin/sh /home/u/.open-walnut/daemon-boot.sh`,
    `200 5001 100 ${V}/daemon service ${V}/daemon --service`,
    `300 5002 1 /home/u/bin/walnut-net service walnut-net serve`,
    `400 5003 1 /usr/bin/bun service bun /home/u/walnut/dist/server.js`,
  ]
  const snap = (...extra: string[]) => [...base, ...extra].join('\n')
  const worker = `500 6000 200,100 ${V}/daemon service ${V}/daemon /home/u/.open-walnut/runtime/dist/lib/hybrid-search/embed-worker.js`
  const session = `510 6001 200,100 /home/u/.local/bin/claude turn claude -p --resume x`

  it('puts the daemon\'s own worker and session CLI in log-only classes, every long-running service in service', () => {
    const c = classifyProcs(parseSnapshot(snap(worker, session)))
    expect(Object.fromEntries(c)).toEqual({ 100: 'service', 200: 'service', 300: 'service', 400: 'service', 500: 'daemon-worker', 510: 'daemon-session' })
  })
  it('logs the daemon\'s embed worker coming and going without an abort, and lists each change with its class', () => {
    const d = compareSnapshots(snap(worker), snap(session))
    expect(d.abort).toEqual([])
    expect(d.lines).toEqual([
      `- 500 6000 [daemon-worker, logged only] ${V}/daemon /home/u/.open-walnut/runtime/dist/lib/hybrid-search/embed-worker.js`,
      '+ 510 6001 [daemon-session, logged only] claude -p --resume x',
    ])
    expect(compareSnapshots(snap(), snap())).toEqual({ lines: [], abort: [], aborted: [] })
  })
  it('ABORTs on a new child of the daemon whose program is not under its version dir', () => {
    const d = compareSnapshots(snap(), snap(`520 6002 200,100 /usr/bin/bun service bun /tmp/other.js`))
    expect(d.abort).toEqual(['+ 520 6002 [service, ABORT] bun /tmp/other.js'])
    // The same change as a record, for a judge's compact detail (mac-judge.ts describeChanged).
    expect(d.aborted).toEqual([{ sign: '+', pid: 520, tick: '6002', program: '/usr/bin/bun', cls: 'service' }])
    // The same program under another version dir, or not under the daemon at all, is not the daemon's own worker either.
    expect(classifyProcs(parseSnapshot(snap(`530 6003 200,100 /home/u/.open-walnut/daemon/versions/zzz/daemon service x`))).get(530)).toBe('service')
    expect(classifyProcs(parseSnapshot(snap(`540 6004 400,1 ${V}/daemon service ${V}/daemon x`))).get(540)).toBe('service')
    expect(classifyProcs(parseSnapshot(snap(`550 6005 400,1 /home/u/.local/bin/claude turn claude -p`))).get(550)).toBe('other')
  })
  it('ABORTs when a service process\'s pid or start tick changed, or it is gone or new', () => {
    const moved = snap().replace(`200 5001 100 ${V}/daemon`, `201 5009 100 ${V}/daemon`)
    expect(compareSnapshots(snap(), moved).abort).toEqual([`- 200 5001 [service, ABORT] ${V}/daemon --service`, `+ 201 5009 [service, ABORT] ${V}/daemon --service`])
    expect(compareSnapshots(snap(), snap().replace('400 5003', '400 5010')).abort).toHaveLength(2)
    expect(compareSnapshots(snap(), base.slice(0, 3).join('\n')).abort).toEqual(['- 400 5003 [service, ABORT] bun /home/u/walnut/dist/server.js'])
    // With the daemon itself gone, its old children are judged without it: they ABORT.
    expect(compareSnapshots(snap(worker), [base[0], base[2], base[3], worker].join('\n')).abort.length).toBeGreaterThan(0)
  })
})

describe('a production self-update during the run (production-watch.ts judgeUpdate: the lead\'s option A)', () => {
  // The shape seen on the other machine on 2026-11-29 (08:54), with invented names: the patterns are a host fact.
  const shape = updateShapePatterns('# the update\nscript /tmp/wu-update.*/update.sh\nprogram /tmp/wu-update.*/daemon\nfile /tmp/wu-update.*/**\nfile /tmp/wu-update-latest-{uid}\nfile /tmp/wu-runtime-{uid}/{new}/**\n')
  const D = '/home/u/.local/share/ow/daemon'
  const NET = '/home/u/.local/state/ow/net/bin/net-0.3.0'
  const boot = [
    `4929 610 4778,4764 /usr/bin/bash service /bin/sh -c /bin/sh '${D}/daemon-boot.sh' >/dev/null 2>&1 # ow-daemon`,
    `4934 611 4929,4778,4764 /usr/bin/bash service /bin/sh ${D}/daemon-boot.sh`,
    `10274 199041 - /home/u/bin/claude turn /home/u/bin/claude __otel-server`,
  ]
  const oldD = [`23895 2873926 4934,4929,4778,4764 ${D}/versions/aaa/daemon service ${D}/versions/aaa/daemon --service`, `23992 2874041 23895,4934,4929 ${NET} service ${NET} run --config x`]
  const before = [...boot, ...oldD, `26314 3541130 23895,4934 ${D}/versions/aaa/daemon service ${D}/versions/aaa/daemon /r/embed-worker.js`].join('\n')
  const sh = `18717 3598543 23895,4934 /usr/bin/bash service /bin/sh /tmp/wu-update.Gey/update.sh`
  const upd = `18834 3598768 18717,23895 /tmp/wu-update.Gey/daemon service /tmp/wu-update.Gey/daemon walnut daemon update --yes --scope cron --executable /tmp/wu-update.Gey/daemon`
  const newD = `19184 3599674 4934,4929 ${D}/versions/bbb/daemon service ${D}/versions/bbb/daemon --service`
  const newNet = `19266 3599765 19184,4934,4929 ${NET} service ${NET} run --config x`
  const worker = `20210 3600866 19184,4934 ${D}/versions/bbb/daemon service ${D}/versions/bbb/daemon /r2/embed-worker.js`
  const mid = [...boot, sh, upd].join('\n')
  const final = [...boot, newD, newNet, worker].join('\n')
  const ctx: UpdateCtx = { uid: '1000', before: new Map([['/tmp/wu-runtime-1000', ['v1']]]) }
  const files = ['f /tmp/wu-update.Gey/update.sh', 'f /tmp/wu-update.r626/chunk_0001', 'f /tmp/wu-update-latest-1000', 'f /tmp/wu-runtime-1000/v2/dist/web/a.js', 'f /tmp/wu-runtime-1000/v2/package.json']

  it('all four conditions together: the production updated itself (daemon aaa -> bbb, its files apart, runtime v2)', () => {
    expect(judgeUpdate(before, [mid], shape, '1000', false)).toMatchObject({ shape: true, why: [] })
    expect(judgeUpdate(before, [mid, final], shape, '1000', true)).toEqual({ shape: true, why: [], daemonBefore: 'aaa', daemonAfter: 'bbb' })
    const w = sortWritten(files.join('\n'), [], { shape, ctx })
    expect(w.update).toEqual(files.map((f) => f.slice(2)))
    expect(w.unknown).toEqual([])
    expect(newNamesOf(w.update, shape, '1000')).toEqual(['v2'])
    expect(productionKeys(before, final)).toBe('19184 3599674,19266 3599765')
  })
  it('(1) another service gone too: ABORT', () => {
    const b2 = `${before}\n400 5003 1 /usr/bin/bun service bun /home/u/walnut/dist/server.js`
    expect(judgeUpdate(b2, [mid, final], shape, '1000', true).why).toEqual(['gone, not the daemon or walnut-net: 400 5003 bun /home/u/walnut/dist/server.js'])
    // Nothing replaced at all: not an update either.
    expect(judgeUpdate(before, [`${before}\n${sh}`], shape, '1000', true).shape).toBe(false)
  })
  it('(2) the new daemon not under daemon-boot.sh, from another folder, or no new walnut-net: ABORT', () => {
    const notUnderBoot = final.replace('19184 3599674 4934,4929', '19184 3599674 18834,1')
    expect(judgeUpdate(before, [mid, notUnderBoot], shape, '1000', true).why[0]).toMatch(/^new, not the update's shape: 19184 3599674/)
    const elsewhere = final.replaceAll(`${D}/versions/bbb/daemon`, '/tmp/x/versions/bbb/daemon')
    expect(judgeUpdate(before, [mid, elsewhere], shape, '1000', true).shape).toBe(false)
    expect(judgeUpdate(before, [mid, [...boot, newD, worker].join('\n')], shape, '1000', true).why).toEqual(['0 new walnut-net(s) running after it (one wanted)'])
    // daemon-boot.sh itself restarted.
    expect(judgeUpdate(before, [mid, final.replace('4934 611 ', '4934 999 ')], shape, '1000', true).why).toContain('daemon-boot.sh itself changed')
  })
  it('(3) an updater outside its folder, without --scope cron, or any other new process: ABORT', () => {
    for (const bad of [sh.replace('/tmp/wu-update.Gey/update.sh', '/var/tmp/wu-update.Gey/update.sh'), upd.replace(' --scope cron', ''), upd.replaceAll('/tmp/wu-update.Gey/daemon', '/tmp/elsewhere/daemon'), `18900 3598800 4934 /usr/bin/bun service bun /tmp/wu-update.Gey/other.js`]) {
      const v = judgeUpdate(before, [[...boot, bad].join('\n'), final], shape, '1000', true)
      expect(v.shape, bad).toBe(false)
      expect(v.why[0], bad).toMatch(/^new, not the update's shape: /)
    }
  })
  it('(4) a file outside its three places, or in a runtime folder that was there before: of unknown source (ABORT)', () => {
    const w = sortWritten([...files, 'f /tmp/wu-runtime-1000/v1/old.js', 'f /tmp/wu-update-latest-1001', 'f /tmp/other.log', 'l /tmp/wu-update.Gey/link'].join('\n'), [], { shape, ctx })
    expect(w.unknown).toEqual(['/tmp/wu-runtime-1000/v1/old.js', '/tmp/wu-update-latest-1001', '/tmp/other.log', '/tmp/wu-update.Gey/link (type l)'])
    // A runtime folder never listed at the start: no file in it can be shown new.
    expect(sortWritten('f /tmp/wu-runtime-1000/v2/a.js\n', [], { shape, ctx: { uid: '1000', before: new Map() } }).unknown).toEqual(['/tmp/wu-runtime-1000/v2/a.js'])
  })
  it('refuses a shape file with a line not of its kinds or not a plain glob under /tmp/', () => {
    for (const bad of ['file /var/tmp/x', 'file /tmp/../x', 'file /tmp/x?', 'file /tmp/{a}/x', 'file /tmp/**/x', 'other /tmp/x', 'file /tmp/x extra', 'file']) expect(() => updateShapePatterns(bad), bad).toThrow()
  })
})

describe('an update seen only in its files (judgeWritten): void under rule A, never a fail', () => {
  const shape = updateShapePatterns('script /tmp/wu-update.*/update.sh\nfile /tmp/wu-update.*/chunk_*\n')
  const ctx: UpdateCtx = { uid: '1000', before: new Map() }
  const chunks = Array.from({ length: 42 }, (_, i) => `f /tmp/wu-update.r626/chunk_${String(i).padStart(4, '0')}`)
  /** The check before the fix (real-world.ts writtenUnknown): an update's file with no update judged was unknown source. */
  const oldUnknown = (w: ReturnType<typeof sortWritten>, u: { voided: boolean } | null) => [...w.unknown, ...w.notes, ...(u?.voided ? [] : w.update.map((f) => `${f} (an update's file, with no update judged one)`))]

  it('its own files only, no update judged (daemon replaced after the run): void, nothing unknown', () => {
    const w = sortWritten(chunks.join('\n'), [], { shape, ctx })
    expect(w.update).toHaveLength(42)
    const j = judgeWritten(w, null)
    expect(j.unknown).toEqual([])
    expect(j.updateBegan).toHaveLength(42)
    expect(UPDATE_BEGAN_REASON).toMatch(/^a production self-update began during this part .*void, not a fail$/)
  })
  it('red control: the old check called the same 42 files unknown (a FAIL)', () => {
    const w = sortWritten(chunks.join('\n'), [], { shape, ctx })
    expect(oldUnknown(w, null)).toHaveLength(42)
    expect(judgeWritten(w, null).unknown).not.toEqual(oldUnknown(w, null))
  })
  it('its files plus a file of unknown source: that file stays unknown (FAIL), and only it', () => {
    const w = sortWritten([...chunks, 'f /tmp/stranger.log'].join('\n'), [], { shape, ctx })
    const j = judgeWritten(w, null)
    expect(j.unknown).toEqual(['/tmp/stranger.log'])
    expect(j.updateBegan).toHaveLength(42)
  })
  it('a written-since note or a non-file stays unknown with an update seen too', () => {
    const w = sortWritten([...chunks, 'l /tmp/wu-update.r626/link', 'written-since: could not list /x'].join('\n'), [], { shape, ctx })
    expect(judgeWritten(w, null).unknown).toEqual(['/tmp/wu-update.r626/link (type l)', 'written-since: could not list /x'])
  })
  it('no update files: unchanged (known source apart, unknown listed, nothing void)', () => {
    const w = sortWritten('f /tmp/a-1.log\nf /tmp/other.log', knownWrittenPatterns('/tmp/a-*.log'), { shape, ctx })
    expect(judgeWritten(w, null)).toEqual({ unknown: ['/tmp/other.log'], updateBegan: [] })
    expect(judgeWritten(sortWritten('', []), null)).toEqual({ unknown: [], updateBegan: [] })
  })
  it('an update judged: the voided one owns its files; an aborted one leaves them unknown, as before', () => {
    const w = sortWritten(chunks.slice(0, 2).join('\n'), [], { shape, ctx })
    expect(judgeWritten(w, { voided: true })).toEqual({ unknown: [], updateBegan: [] })
    const j = judgeWritten(w, { voided: false })
    expect(j.updateBegan).toEqual([])
    expect(j.unknown).toEqual(oldUnknown(w, { voided: false }))
    expect(j.unknown).toHaveLength(2)
  })
})

describe('written-since sorted by source (real-world.ts knownWrittenPatterns, sortWritten)', () => {
  // Invented names in the shape of the host's own component files (the real list is a host fact, outside this repo).
  const known = knownWrittenPatterns('# the host agents\n/tmp/agentx-trace-l1-*.log\n\n/tmp/agentx-trace-l2-*.log\n/tmp/agenty-trace-*/agenty.log\n')
  it('reads one glob a line, and refuses one not under /tmp, with .., or with a wildcard other than *', () => {
    expect(known.map((r) => r.source)).toEqual(['^\\/tmp\\/agentx-trace-l1-[^/]*\\.log$', '^\\/tmp\\/agentx-trace-l2-[^/]*\\.log$', '^\\/tmp\\/agenty-trace-[^/]*\\/agenty\\.log$'])
    for (const bad of ['/var/tmp/x-*.log', 'tmp/x.log', '/tmp/../home/u/x', '/tmp/x-?.log', '/tmp/x-[12].log', '/tmp/{a,b}.log', '/tmp/a b.log']) expect(() => knownWrittenPatterns(bad), bad).toThrow(/plain glob under \/tmp/)
    expect(knownWrittenPatterns('# none\n')).toEqual([])
  })
  it('lists the matching regular files under /tmp as known source, and every other file, link or note as unknown', () => {
    const r = sortWritten([
      'f /tmp/agentx-trace-l1-2026-11-29.log',
      'f /tmp/agentx-trace-l2-abc.log',
      'f /tmp/agenty-trace-x1/agenty.log',
      'l /tmp/agentx-trace-l1-link.log',
      'f /tmp/agentx-trace-l3-x.log',
      'f /tmp/sub/agentx-trace-l1-x.log',
      'f /tmp/agentx-trace-l1-x.logs',
      'f /var/tmp/agentx-trace-l1-x.log',
      'f /tmp/agenty-trace-x1/other.log',
      'f /tmp/agenty-trace-a/b/agenty.log',
      'f /home/u/notes.txt',
      'written-since: /tmp timed out after 60 s: the list of /tmp is partial',
      '',
    ].join('\n'), known)
    expect(r.known).toEqual(['/tmp/agentx-trace-l1-2026-11-29.log', '/tmp/agentx-trace-l2-abc.log', '/tmp/agenty-trace-x1/agenty.log'])
    expect(r.unknown).toEqual([
      '/tmp/agentx-trace-l1-link.log (type l)', '/tmp/agentx-trace-l3-x.log', '/tmp/sub/agentx-trace-l1-x.log', '/tmp/agentx-trace-l1-x.logs', '/var/tmp/agentx-trace-l1-x.log',
      '/tmp/agenty-trace-x1/other.log', '/tmp/agenty-trace-a/b/agenty.log', '/home/u/notes.txt',
    ])
    expect(r.notes).toHaveLength(1)
    // With no list given, every file is of unknown source.
    expect(sortWritten('f /tmp/agentx-trace-l1-a.log\n', []).unknown).toEqual(['/tmp/agentx-trace-l1-a.log'])
  })
  it('written-since.sh prints each file with its type, files only, since the time given', () => {
    const d = tmp('ws')
    fs.writeFileSync(path.join(d, 'old'), 'x')
    fs.utimesSync(path.join(d, 'old'), 1000, 1000)
    const since = Math.floor(Date.now() / 1000) - 5
    fs.mkdirSync(path.join(d, 'sub'))
    fs.writeFileSync(path.join(d, 'sub', 'new.log'), 'x')
    fs.symlinkSync('new.log', path.join(d, 'sub', 'link'))
    const out = execFileSync('sh', [path.join(REAL, 'written-since.sh'), String(since)], { encoding: 'utf8', env: { ...process.env, WRITTEN_SINCE_DIRS: d } })
    expect(out.split('\n').filter(Boolean).sort()).toEqual([`f ${path.join(d, 'sub', 'new.log')}`, `l ${path.join(d, 'sub', 'link')}`])
  })
})

describe('the fake transport\'s guard (real-world.ts watchLocalAccess)', () => {
  it('records each read or write of this process under B\'s root, and none elsewhere, until stopped', async () => {
    const root = tmp('guard')
    fs.mkdirSync(path.join(root, 'b2b-real', 'x'), { recursive: true })
    fs.writeFileSync(path.join(root, 'b2b-real', 'x', 'f'), 'b')
    fs.writeFileSync(path.join(root, 'here'), 'a')
    const g = watchLocalAccess(path.join(root, 'b2b-real'))
    try {
      fs.readFileSync(path.join(root, 'here'), 'utf8')
      fs.existsSync(`${root}/b2b-realx`)
      expect(g.hits()).toEqual([])
      fs.readFileSync(path.join(root, 'b2b-real', 'x', 'f'), 'utf8')
      await fs.promises.readdir(path.join(root, 'b2b-real'))
      fs.renameSync(path.join(root, 'here'), path.join(root, 'b2b-real', 'here'))
      expect(g.hits().map((h) => h.split('(')[0])).toEqual(['fs.readFileSync', 'fs.promises.readdir', 'fs.renameSync'])
    } finally {
      g.stop()
    }
    fs.readFileSync(path.join(root, 'b2b-real', 'x', 'f'), 'utf8')
    expect(g.hits()).toHaveLength(3)
  })
})

describe('the ssh transport: only the master\'s socket, the same port on both machines', () => {
  function recorder(): { calls: string[][]; spawnSsh: (args: string[]) => ChildProcessWithoutNullStreams } {
    const calls: string[][] = []
    return { calls, spawnSsh: (args) => { calls.push(args); return spawn('/bin/sh', ['-c', 'exit 0'], { stdio: ['pipe', 'pipe', 'pipe'] }) } }
  }
  it('never connects on its own, never takes a host key it does not have, never prompts', () => {
    const t = new SshTransport({ host: 'box-one', socket: '/s/m', spawnSsh: recorder().spawnSsh })
    const a = t.clientArgs().join(' ')
    expect(a).toContain('-S /s/m')
    expect(a).toContain('ControlMaster=no')
    expect(a).toContain('ProxyCommand=/bin/false')
    expect(a).toContain('BatchMode=yes')
    expect(a).toContain('StrictHostKeyChecking=yes')
    expect(a).not.toMatch(/StrictHostKeyChecking=no|UserKnownHostsFile/)
  })
  it('a remote command keeps its script and arguments whole through the login shell that parses it', () => {
    const t = new SshTransport({ host: 'h', socket: '/s', spawnSsh: recorder().spawnSsh })
    const script = `printf '%s|%s|%s\\n' "$1" "$2" "it's"`
    const line = t.remoteCommand(script, ['a b', `c'd"e`])
    // What sshd does with it: the account's shell runs it as one -c string.
    expect(execFileSync('/bin/sh', ['-c', line], { encoding: 'utf8' })).toBe(`a b|c'd"e|it's\n`)
    expect(shq(`x'y`)).toBe(`'x'\\''y'`)
  })
  // The master, played here: a -L forward listens on its unix socket and passes to `remote` (the other machine's
  // 127.0.0.1:P: another port of this computer, since its loopback is this one); a -R forward is only recorded
  // (the test connects to its socket as the other machine's listener would).
  function fakeMaster(remote: number) {
    const calls: string[][] = []
    const listeners = new Map<string, net.Server>()
    const spawnSsh = (args: string[]) => {
      calls.push(args)
      const i = args.indexOf('-O')
      const op = args[i + 1]
      const flag = args[i + 2]
      const spec = args[i + 3] ?? ''
      let script = 'exit 0'
      if (op === 'forward' && flag === '-L') {
        const sock = spec.split(':')[0]!
        const srv = net.createServer({ allowHalfOpen: true }, (a) => { const b = net.connect({ port: remote, host: '127.0.0.1', allowHalfOpen: true }); a.pipe(b); b.pipe(a); a.on('error', () => b.destroy()); b.on('error', () => a.destroy()) })
        listeners.set(sock, srv)
        srv.listen({ path: sock })
      }
      if (op === 'cancel' && flag === '-L') { const sock = spec.split(':')[0]!; listeners.get(sock)?.close(); listeners.delete(sock) }
      return spawn('/bin/sh', ['-c', script], { stdio: ['pipe', 'pipe', 'pipe'] })
    }
    return { calls, spawnSsh, stop: () => { for (const l of listeners.values()) l.close() } }
  }
  /** Every TCP address any server listens on while `fn` runs (the class guard: only 127.0.0.1). */
  async function recordListens<T>(fn: () => Promise<T>): Promise<{ result: T; tcp: Array<string | undefined>; paths: string[] }> {
    const orig = net.Server.prototype.listen
    const tcp: Array<string | undefined> = []
    const paths: string[] = []
    net.Server.prototype.listen = function (this: net.Server, ...a: unknown[]) {
      const first = a[0]
      if (first && typeof first === 'object' && 'path' in first) paths.push(String((first as { path: string }).path))
      else if (typeof first === 'string' && Number.isNaN(Number(first))) paths.push(first)
      else if (first && typeof first === 'object') tcp.push((first as { host?: string }).host)
      else tcp.push(typeof a[1] === 'string' ? a[1] : undefined)
      return (orig as (...x: unknown[]) => net.Server).apply(this, a)
    } as typeof net.Server.prototype.listen
    try { return { result: await fn(), tcp, paths } } finally { net.Server.prototype.listen = orig }
  }
  /** What a -L or -R spec asks the master to listen on (TCP address, or null for a unix socket) and to reach. */
  function specListen(flag: string, spec: string): { listenTcp: string | null; target: string } {
    if (flag === '-L') return spec.startsWith('/') ? { listenTcp: null, target: spec.split(':').slice(1).join(':') } : { listenTcp: spec.split(':')[0]!.length ? spec.split(':')[0]! : '', target: '?' }
    const m = /^([^:]+):(\d+):(.+)$/.exec(spec)
    return { listenTcp: m ? m[1]! : '', target: m ? m[3]! : '?' }
  }
  const tunnelSetup = () => {
    const dir = tmp('tun')
    fs.chmodSync(dir, 0o700)
    return { dir, socket: path.join(dir, 'm') }
  }
  const freePort = async () => { const p = net.createServer(); await new Promise<void>((res) => p.listen(0, '127.0.0.1', () => res())); const n = (p.address() as net.AddressInfo).port; await new Promise<void>((res) => p.close(() => res())); return n }

  it('forward(P) asks the master for a unix-socket -L to the other machine\'s 127.0.0.1:P and relays a port of the container\'s own pick (never P: that number may be taken here) to that socket; reverse(P) a relay on a unix socket and the master\'s -R to it; close cancels both exact specs, ends the master and removes the sockets', async () => {
    const { dir, socket } = tunnelSetup()
    const echo = net.createServer((s) => s.pipe(s))
    await new Promise<void>((res) => echo.listen(0, '127.0.0.1', () => res()))
    const m = fakeMaster((echo.address() as net.AddressInfo).port)
    const t = new SshTransport({ host: 'box-one', socket, spawnSsh: m.spawnSsh })
    const P = await freePort()
    const here = await t.forward(P)
    expect(here).not.toBe(P)
    expect(m.calls.at(-1)).toEqual([...t.clientArgs(), '-O', 'forward', '-L', `${dir}/f-${P}.sock:127.0.0.1:${P}`, 'box-one'])
    const got = await new Promise<string>((res, rej) => { const c = net.connect(here, '127.0.0.1', () => c.end('ping')); let b = ''; c.on('data', (d) => { b += d }); c.on('end', () => res(b)); c.on('error', rej) })
    expect(got).toBe('ping')
    // reverse: a relay on the unix socket to the container's loopback, where the service listens; the master's -R names that socket.
    const svc = net.createServer((s) => s.end('pong'))
    await new Promise<void>((res) => svc.listen(0, '127.0.0.1', () => res()))
    const Q = (svc.address() as net.AddressInfo).port
    await t.reverse(Q)
    expect(m.calls.at(-1)).toEqual([...t.clientArgs(), '-O', 'forward', '-R', `127.0.0.1:${Q}:${dir}/r-${Q}.sock`, 'box-one'])
    const back = await new Promise<string>((res, rej) => { const c = net.connect({ path: `${dir}/r-${Q}.sock` }); let b = ''; c.on('data', (d) => { b += d }); c.on('end', () => res(b)); c.on('error', rej) })
    expect(back).toBe('pong')
    await t.close({ master: true })
    const tail = m.calls.slice(-3).map((c) => c.slice(t.clientArgs().length).join(' '))
    expect(tail).toEqual([`-O cancel -L ${dir}/f-${P}.sock:127.0.0.1:${P} box-one`, `-O cancel -R 127.0.0.1:${Q}:${dir}/r-${Q}.sock box-one`, '-O exit box-one'])
    expect(fs.readdirSync(dir)).toEqual([])
    m.stop()
    await new Promise<void>((res) => echo.close(() => res()))
    await new Promise<void>((res) => svc.close(() => res()))
  })
  it('unforward(P) cancels that one -L forward and closes its relay and socket; the others stay', async () => {
    const { dir, socket } = tunnelSetup()
    const m = fakeMaster(1)
    const t = new SshTransport({ host: 'box-one', socket, spawnSsh: m.spawnSsh })
    const P = await freePort()
    const here = await t.forward(P)
    await t.unforward(P)
    expect(m.calls.at(-1)).toEqual([...t.clientArgs(), '-O', 'cancel', '-L', `${dir}/f-${P}.sock:127.0.0.1:${P}`, 'box-one'])
    const refused = await new Promise<boolean>((res) => { const c = net.connect(here, '127.0.0.1'); c.on('connect', () => { c.destroy(); res(false) }); c.on('error', () => res(true)) })
    expect(refused).toBe(true)
    expect(fs.readdirSync(dir)).toEqual([])
    // Closed once: close() has no forward left to cancel.
    await t.close()
    expect(m.calls.filter((c) => c.includes('cancel')).length).toBe(1)
    m.stop()
  })
  it('a stale socket file of an earlier run does not stop a forward (the master would not replace it)', async () => {
    const { dir, socket } = tunnelSetup()
    const m = fakeMaster(1)
    const t = new SshTransport({ host: 'box-one', socket, spawnSsh: m.spawnSsh })
    const P = await freePort()
    fs.writeFileSync(`${dir}/f-${P}.sock`, 'stale')
    await t.forward(P)
    expect((fs.statSync(`${dir}/f-${P}.sock`).mode & 0o170000) === 0o140000).toBe(true)
    await t.close()
    m.stop()
  })
  it('class guard: no forward spec and no relay listens on a TCP address other than 127.0.0.1 (the docker bridge included)', async () => {
    const { dir, socket } = tunnelSetup()
    const m = fakeMaster(1)
    const t = new SshTransport({ host: 'box-one', socket, spawnSsh: m.spawnSsh })
    const ports = [await freePort(), await freePort(), await freePort()]
    const { tcp, paths } = await recordListens(async () => {
      for (const p of ports.slice(0, 2)) await t.forward(p)
      await t.reverse(ports[2]!)
      await t.unforward(ports[0]!)
      await t.close({ master: true })
    })
    // Every spec the master was asked for.
    const specs = m.calls.filter((c) => c.includes('-O') && (c.includes('forward') || c.includes('cancel'))).map((c) => { const i = c.findIndex((x) => x === '-L' || x === '-R'); return { flag: c[i]!, spec: c[i + 1]! } })
    expect(specs.length).toBe(3 + 3)
    for (const { flag, spec } of specs) {
      const { listenTcp, target } = specListen(flag, spec)
      // -L: a unix socket in the owner-only folder, never a TCP bind. -R: the other machine's loopback only.
      if (flag === '-L') expect(listenTcp).toBeNull()
      else expect(listenTcp).toBe('127.0.0.1')
      expect(target === `127.0.0.1:${ports[0]}` || target === `127.0.0.1:${ports[1]}` || target.startsWith(`${dir}/r-`)).toBe(true)
    }
    // Every listener this transport started: 127.0.0.1 or a unix socket in that folder.
    expect(tcp.length).toBeGreaterThan(0)
    for (const h of tcp) expect(h).toBe('127.0.0.1')
    for (const p of paths) expect(p.startsWith(`${dir}/`)).toBe(true)
    m.stop()
  })
  it('red: a forward never listens here under the other machine\'s number, even when this computer holds it (listening on it would fail with EADDRINUSE)', async () => {
    const { socket } = tunnelSetup()
    const m = fakeMaster(1)
    const t = new SshTransport({ host: 'box-one', socket, spawnSsh: m.spawnSsh })
    // Another process of this computer holds the number the other machine's daemon took.
    const holder = net.createServer()
    await new Promise<void>((res) => holder.listen(0, '127.0.0.1', () => res()))
    const P = (holder.address() as net.AddressInfo).port
    const here = await t.forward(P)
    expect(here).not.toBe(P)
    expect(here).toBeGreaterThan(0)
    // `here`: exactly that port, for a port the run chose below both ephemeral ranges.
    const fixed = await freePort()
    expect(await t.forward(fixed + 0, { here: fixed })).toBe(fixed)
    await t.close()
    m.stop()
    await new Promise<void>((res) => holder.close(() => res()))
  })
  it('red: two forward(P) at once (the 1 s follower while the first waits for the master) ask the master once and share one relay', async () => {
    const { socket } = tunnelSetup()
    const m = fakeMaster(1)
    const t = new SshTransport({ host: 'box-one', socket, spawnSsh: m.spawnSsh })
    const P = await freePort()
    const [a, b] = await Promise.all([t.forward(P), t.forward(P)])
    expect(a).toBe(b)
    expect(m.calls.filter((c) => c.includes('-O') && c.includes('forward')).length).toBe(1)
    await t.unforward(P)
    // Opened again after an unforward: a new forward.
    await t.forward(P)
    expect(m.calls.filter((c) => c.includes('-O') && c.includes('forward')).length).toBe(2)
    await t.close()
    m.stop()
  })
  it('red: a forward(P) asked while unforward(P) runs is a new forward, opened after the teardown, never the old port being closed', async () => {
    const { socket } = tunnelSetup()
    const remote = net.createServer((c) => { c.on('error', () => {}); c.end('hi') })
    await new Promise<void>((r) => remote.listen(0, '127.0.0.1', r))
    const m = fakeMaster((remote.address() as net.AddressInfo).port)
    const t = new SshTransport({ host: 'box-one', socket, spawnSsh: m.spawnSsh })
    const P = await freePort()
    const first = await t.forward(P)
    const [, again] = await Promise.all([t.unforward(P), t.forward(P)])
    expect(again).not.toBe(first)
    const got = await new Promise<string>((res) => { let d = ''; const c = net.connect(again, '127.0.0.1'); c.on('data', (x) => { d += x }); c.on('error', () => res('error')); c.on('close', () => res(d)) })
    expect(got).toBe('hi')
    expect(m.calls.filter((c) => c.includes('-O') && c.includes('forward')).length).toBe(2)
    await t.close()
    m.stop()
    await new Promise<void>((r) => remote.close(() => r()))
  })
  it('OncePerKey: calls at once join one, a done value is kept, a failure is dropped (the next call tries again), forget waits for the call', async () => {
    const o = new OncePerKey<number, number>()
    let starts = 0
    let release!: (n: number) => void
    const slow = () => { starts++; return new Promise<number>((r) => { release = r }) }
    const both = Promise.all([o.run(1, slow), o.run(1, slow)])
    release(7)
    expect(await both).toEqual([7, 7])
    expect(await o.run(1, slow)).toBe(7)
    expect(starts).toBe(1)
    await expect(o.run(2, async () => { starts++; throw new Error('no') })).rejects.toThrow('no')
    await new Promise((r) => setImmediate(r))
    expect(await o.run(2, async () => { starts++; return 9 })).toBe(9)
    expect(starts).toBe(3)
    expect(await o.forget(2)).toBe(true)
    expect(await o.forget(2)).toBe(false)
  })
  it('red: forwardedHere: the port here of B\'s port is the forward\'s own; with no forward open it is no guess of B\'s number, except on the pure fake\'s one loopback', () => {
    const localOf = new Map([[53092, 40123]])
    const ssh = new SshTransport({ host: 'h', socket: path.join(os.tmpdir(), 'nosuch', 'm.sock') })
    expect(forwardedHere(localOf, 53092, ssh)).toBe(40123)
    // Run c509f8's hazard: B's number dialed here reaches whatever holds it on this computer.
    expect(() => forwardedHere(localOf, 53100, ssh)).toThrow(/no forward of B's port 53100 is open/)
    expect(forwardedHere(localOf, 53100, new FakeTransport())).toBe(53100)
  })
  it('startForwardRelay picks a port of its own, never the one it is told is the other machine\'s', async () => {
    const r = await startForwardRelay({ host: '127.0.0.1', port: 9 }, 0)
    expect(r.port).toBeGreaterThan(0)
    const again = await startForwardRelay({ host: '127.0.0.1', port: 9 }, r.port)
    expect(again.port).not.toBe(r.port)
    await r.close(); await again.close()
    // `here` (a port the run chose below both ephemeral ranges): exactly that port.
    const want = await freePort()
    const fixed = await startForwardRelay({ host: '127.0.0.1', port: 9 }, want, { here: want })
    expect(fixed.port).toBe(want)
    await fixed.close()
  })
  it('startRelay refuses to listen on any TCP address but 127.0.0.1', async () => {
    for (const host of ['0.0.0.0', '::', '172.17.0.1', '127.0.0.2', 'localhost']) await expect(startRelay(host, await freePort(), '127.0.0.1', 9)).rejects.toThrow(/only 127\.0\.0\.1/)
  })
  it('a control socket folder open to other users, or a link socket path longer than the limit, is refused before the master is asked', async () => {
    const m = fakeMaster(1)
    const open = tmp('open')
    fs.chmodSync(open, 0o755)
    const t1 = new SshTransport({ host: 'box-one', socket: path.join(open, 'm'), spawnSsh: m.spawnSsh })
    await expect(t1.forward(7600)).rejects.toThrow(/open to other users.*chmod 700/)
    await expect(t1.reverse(7600)).rejects.toThrow(/open to other users/)
    const deep = path.join(tmp('deep'), 'x'.repeat(MAX_SOCKET_PATH))
    fs.mkdirSync(deep, { mode: 0o700 })
    const t2 = new SshTransport({ host: 'box-one', socket: path.join(deep, 'm'), spawnSsh: m.spawnSsh })
    await expect(t2.forward(7600)).rejects.toThrow(new RegExp(`at most ${MAX_SOCKET_PATH}`))
    await expect(t2.reverse(7600)).rejects.toThrow(/at most 103/)
    expect(m.calls).toEqual([])
    // The longest path still allowed works as a name.
    const ok = tmp('ok')
    const t3 = new SshTransport({ host: 'box-one', socket: path.join(ok, 'm'), spawnSsh: m.spawnSsh })
    await t3.forward(7601)
    await t3.close()
    m.stop()
  })
  it('the transport source holds no bridge address, no wildcard bind and no other TCP listen host', () => {
    const src = fs.readFileSync(path.join(REPO, 'scripts', 'leader-switch', 'transport.ts'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
    expect(src).not.toMatch(/bridge|0\.0\.0\.0|networkInterfaces|\/proc\/net\/route/)
    // Every TCP listener it starts is startEndpointRelay's, which only takes 127.0.0.1.
    expect(src.match(/\.listen\(/g)?.length).toBe(2)
  })
  it('a forward the master refuses is an error naming it', async () => {
    const { dir, socket } = tunnelSetup()
    const t = new SshTransport({ host: 'box-one', socket, spawnSsh: () => spawn('/bin/sh', ['-c', 'echo "Port forwarding failed" >&2; exit 255'], { stdio: ['pipe', 'pipe', 'pipe'] }) })
    await expect(t.forward(45999)).rejects.toThrow(new RegExp(`ssh -O forward -L ${dir}/f-45999.sock:127.0.0.1:45999 box-one: Port forwarding failed`))
  })
  it('a relay passes bytes both ways', async () => {
    const svc = net.createServer((s) => s.pipe(s))
    await new Promise<void>((res) => svc.listen(0, '127.0.0.1', () => res()))
    const relay = await startRelay('127.0.0.1', 46_001, '127.0.0.1', (svc.address() as net.AddressInfo).port)
    const got = await new Promise<string>((res, rej) => { const c = net.connect(46_001, '127.0.0.1', () => c.end('x'.repeat(100_000))); let n = ''; c.on('data', (d) => { n += d }); c.on('end', () => res(n)); c.on('error', rej) })
    expect(got.length).toBe(100_000)
    await relay.close()
    await new Promise<void>((res) => svc.close(() => res()))
  })
})

describe('the agent over the fake transport (machine-agent.ts, machine-io.ts AgentIO)', () => {
  function agentEnv(root: string): Record<string, string> {
    const home = path.join(root, 'machine')
    return {
      HOME: home, USERPROFILE: home, TMPDIR: path.join(root, 'tmp'), XDG_STATE_HOME: `${home}/.local/state`, XDG_DATA_HOME: `${home}/.local/share`,
      XDG_CONFIG_HOME: `${home}/.config`, XDG_CACHE_HOME: `${home}/.cache`, PATH: process.env.PATH ?? '', WALNUT_REHEARSAL_ROOT: root, WALNUT_REHEARSAL_PIDS: path.join(root, 'run', 'pids.jsonl'),
    }
  }
  function startAgent(root: string, env: Record<string, string>): AgentIO {
    for (const d of ['run', 'tmp', 'machine']) fs.mkdirSync(path.join(root, d), { recursive: true })
    const t = new FakeTransport({ PATH: process.env.PATH ?? '' })
    const words = Object.entries(env).map(([k, v]) => shq(`${k}=${v}`)).join(' ')
    const p = t.spawn(`cd ${shq(REPO)} && exec env -i ${words} ${shq(process.execPath)} scripts/leader-switch/machine-agent.ts`)
    procs.push(p)
    return new AgentIO('fake', p)
  }
  it('answers each operation on the other machine, errors as errors, and ends when its stdin ends', async () => {
    const root = tmp('agent')
    const io = startAgent(root, agentEnv(root))
    const hello = await io.hello
    expect(hello.repo).toBe(REPO)
    const f = path.join(root, 'machine', 'x', 'a.txt')
    await io.op('write', f, 'hello é')
    expect(await io.op('text', f)).toBe('hello é')
    expect(await io.op('exists', f)).toBe(true)
    expect(await io.op('ls', path.dirname(f))).toEqual(['a.txt'])
    expect(await io.op('text', path.join(root, 'none'))).toBeNull()
    expect(await io.op('readMayAct', path.join(root, 'machine', 'no-home'))).toEqual([])
    expect(await io.op('runtime')).toEqual({ bun: process.execPath, repo: REPO })
    await expect(io.op('rename', path.join(root, 'none'), path.join(root, 'x'))).rejects.toThrow(/rename on fake: ENOENT/)
    await expect(io.op('stopPid', 1, 100)).rejects.toThrow(/refused to signal pid 1/)
    // Concurrent operations each get their own answer.
    const many = await Promise.all(Array.from({ length: 20 }, (_, i) => io.op('now').then((n) => typeof n === 'number' && i)))
    expect(many).toEqual(Array.from({ length: 20 }, (_, i) => i))
    const pids = fs.readFileSync(path.join(root, 'run', 'pids.jsonl'), 'utf8')
    expect(JSON.parse(pids.split('\n')[0]!)).toMatchObject({ pid: hello.pid, what: 'agent' })
    await io.close(5_000)
    expect(io.endedWhy).toMatch(/exited/)
    await expect(io.op('now')).rejects.toThrow(/exited/)
  })
  it('refuses a writing operation that names a place outside its root (a path of the other machine), reads it as before', async () => {
    const root = tmp('agent-out')
    const elsewhere = tmp('agent-a')
    const io = startAgent(root, agentEnv(root))
    await io.hello
    const gate = path.join(elsewhere, 'machines', 'a', 'gate-x')
    await expect(io.op('write', gate, 'go')).rejects.toThrow(/refused, outside the rehearsal root .*write argument 0: .*gate-x/)
    expect(fs.existsSync(path.dirname(gate))).toBe(false)
    await expect(io.op('mkdir', path.join(elsewhere, 'd'))).rejects.toThrow(/outside the rehearsal root/)
    await expect(io.op('rename', path.join(root, 'machine', 'a'), path.join(elsewhere, 'b'))).rejects.toThrow(/rename argument 1/)
    fs.writeFileSync(path.join(elsewhere, 'r.txt'), 'read me')
    expect(await io.op('text', path.join(elsewhere, 'r.txt'))).toBe('read me')
    await io.op('write', path.join(root, 'machine', 'ok.txt'), 'inside')
    expect(fs.readFileSync(path.join(root, 'machine', 'ok.txt'), 'utf8')).toBe('inside')
    await io.close(5_000)
  })
  it('names each place of a writing operation outside the root (machine-ops.ts placesOutside), none for a read', () => {
    const R = '/x/b2b-real'
    expect(placesOutside('write', [`${R}/machine/f`, 'go'], R)).toEqual([])
    expect(placesOutside('write', ['/tmp/rbr/machines/a/gate-1', 'go'], R)).toEqual(['write argument 0: /tmp/rbr/machines/a/gate-1'])
    expect(placesOutside('write', [`${R}-other/f`, 'go'], R)).toEqual([`write argument 0: ${R}-other/f`])
    expect(placesOutside('write', [`${R}/../elsewhere`, 'go'], R)).toHaveLength(1)
    expect(placesOutside('startDaemon', [{ dir: `${R}/d`, home: '/home/u/.open-walnut', bin: `${R}/bin`, env: { X: '/anywhere' } }], R)).toEqual(['startDaemon home: /home/u/.open-walnut'])
    expect(placesOutside('writeBin', [`${R}/bin`, { profileHome: '/home/u' }], R)).toEqual(['writeBin profileHome: /home/u'])
    expect(placesOutside('text', ['/etc/passwd'], R)).toEqual([])
    expect(placesOutside('processesIn', [['/tmp/rbr/machines/a/home']], R)).toEqual([])
    // A signal's folder is a place too: only processes under the root are ever signalled there.
    expect(placesOutside('endPid', [4242, `${R}/machines/b`], R)).toEqual([])
    expect(placesOutside('endPid', [4242, '/home/u'], R)).toEqual(['endPid argument 1: /home/u'])
    expect(placesOutside('pausePid', [4242, '/'], R)).toEqual(['pausePid argument 1: /'])
    expect(placesOutside('pauseAtNewSession', [{ db: `${R}/s.db`, under: '/home/u', pid: 1, taskId: 't', known: [], timeoutMs: 1, cancel: `${R}/c` }], R)).toEqual(['pauseAtNewSession under: /home/u'])
  })
  it('keeps w-b\'s setup-only link there until it is stopped: a host service\'s leader door over the witness root, on loopback', async () => {
    const root = tmp('agent-setup')
    const io = startAgent(root, agentEnv(root))
    await io.hello
    const connects = (port: number) => new Promise<boolean>((r) => { const s = net.connect(port, '127.0.0.1'); s.on('connect', () => { s.destroy(); r(true) }); s.on('error', () => r(false)) })
    try {
      const s = await io.op('startSetupWitness', { host: 'machine-b', root: path.join(root, 'machine', 'leader-witness') }) as { handle: string; port: number }
      await io.op('setSetupWitnessWalnut', s.handle, 'walnut-x')
      const { requestOver } = await import('../../src/core/host-server/request-over.js')
      // A witness call with no record: the door answers it (any answer is the door's), over one connection.
      const res = await requestOver(net.connect(s.port, '127.0.0.1'), 'POST', '/host-api/witness/request', Buffer.from(JSON.stringify({ v: 1, walnutId: 'walnut-x', witness: 'w-b', op: { kind: 'read' } })), 5_000)
      expect(res.status).toBeGreaterThanOrEqual(200)
      await io.op('stopKept', s.handle)
      expect(await connects(s.port)).toBe(false)
    } finally {
      await io.close(5_000)
    }
  })
  it('signals no pid it did not start that runs outside its root (stopPid)', async () => {
    const root = tmp('agent-stop')
    const io = startAgent(root, agentEnv(root))
    await io.hello
    const outside = sleeper(os.tmpdir())
    await until(() => !!outside.pid && alive(outside.pid))
    try {
      expect(await io.op('stopPid', outside.pid!, 500)).toBe(false)
      expect(ended(outside)).toBe(false)
    } finally {
      await io.close(5_000)
    }
  })
  it('sends a fault signal only to a process one of its operations started, while it still is that one (signal)', async () => {
    const root = tmp('agent-signal')
    const io = startAgent(root, agentEnv(root))
    await io.hello
    const outside = sleeper(os.tmpdir())
    await until(() => !!outside.pid && alive(outside.pid))
    // Started by an operation of the agent (a server by hand), working under its root as everything it starts there does.
    const m = { id: 'machine-x', dir: path.join(root, 'machine'), home: path.join(root, 'machine', 'home'), standbyDir: path.join(root, 'machine', 'standby'), port: 1, env: {}, start: ['/bin/sh', '-c', `cd ${shq(root)} && exec sleep 300`] }
    const state = (pid: number) => { try { return fs.readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1]![0] } catch { return 'gone' } }
    try {
      const { pid } = await io.op('byHandStart', m, 'signal')
      await until(() => { try { return fs.readlinkSync(`/proc/${pid}/cwd`) === fs.realpathSync(root) } catch { return false } })
      await expect(io.op('signal', 1, 'SIGKILL')).rejects.toThrow(/refused to signal pid 1\b/)
      await expect(io.op('signal', -pid, 'SIGKILL')).rejects.toThrow(/refused to signal pid -\d+/)
      await expect(io.op('signal', outside.pid!, 'SIGKILL')).rejects.toThrow(/no operation here started it/)
      await expect(io.op('signal', pid, 'SIGTERM' as 'SIGKILL')).rejects.toThrow(/refused the signal SIGTERM/)
      expect(ended(outside)).toBe(false)
      expect(await io.op('signal', pid, 'SIGSTOP')).toBe(true)
      await until(() => state(pid) === 'T')
      expect(await io.op('signal', pid, 'SIGCONT')).toBe(true)
      await until(() => state(pid) !== 'T')
      expect(await io.op('signal', pid, 'SIGKILL')).toBe(true)
      await until(() => state(pid) === 'gone' || state(pid) === 'Z')
      await expect(io.op('signal', pid, 'SIGCONT')).rejects.toThrow(/gone, or no longer the process started here/)
    } finally {
      await io.close(5_000)
    }
  })
  it('refuses to run when a place of its env is outside its root, and the channel says so', async () => {
    const root = tmp('agent-refuse')
    const io = startAgent(root, { ...agentEnv(root), TMPDIR: os.tmpdir() })
    await expect(io.hello).rejects.toThrow(/exited \(2\)/)
  })
  it('a path under a registered root is read through that machine\'s agent, every other one here', async () => {
    const root = tmp('route')
    const io = startAgent(root, agentEnv(root))
    await io.hello
    const off = registerMachineRoot(root, io)
    try {
      expect(ioAt(path.join(root, 'machine', 'a'))).toBe(io)
      expect(ioAt(root)).toBe(io)
      expect(ioAt(`${root}-sibling/a`)).toBe(LOCAL)
      expect(ioAt('/tmp')).toBe(LOCAL)
    } finally {
      off()
      await io.close(5_000)
    }
    expect(ioAt(path.join(root, 'machine'))).toBe(LOCAL)
  })
})

describe('the other machine\'s scripts (real/*.sh) on folders and processes of this computer', () => {
  it('make-root.sh makes a fresh owner-only root with its start tick and the refusing stand-ins, and refuses one that exists', () => {
    const base = tmp('root')
    const R = path.join(base, 'b2b-real')
    const r = sh('make-root.sh', [R, 'run-1'])
    expect(r.code, r.out).toBe(0)
    expect(fs.statSync(R).mode & 0o777).toBe(0o700)
    expect(fs.readFileSync(path.join(R, 'run', 'started'), 'utf8').trim()).toMatch(/^\d+$/)
    expect(fs.readFileSync(path.join(R, 'run', 'id'), 'utf8').trim()).toBe('run-1')
    for (const n of ['crontab', 'systemctl', 'ssh', 'claude']) expect(() => execFileSync(path.join(R, 'bin', n), { stdio: 'pipe' })).toThrow()
    expect(sh('make-root.sh', [R, 'run-2']).code).toBe(2)
    expect(sh('make-root.sh', ['/x', 'r']).code).toBe(2)
  })
  it('cleanup.sh ends by pid only the processes under the root started after it, leaves every other one, and removes the root', async () => {
    const base = tmp('clean')
    const R = path.join(base, 'b2b-real')
    expect(sh('make-root.sh', [R, 'r']).code).toBe(0)
    fs.mkdirSync(path.join(R, 'machine', 'work'), { recursive: true })
    const ours = sleeper(path.join(R, 'machine', 'work'))
    const outside = sleeper(base)
    // A recorded pid that is another process now (its start tick differs): named, left alone, no reason to keep the root.
    const reused = sleeper(os.tmpdir())
    await until(() => !!reused.pid && tickOf(reused.pid) !== null)
    fs.appendFileSync(path.join(R, 'run', 'pids.jsonl'), `${JSON.stringify({ pid: reused.pid, tick: tickOf(reused.pid!)! + 1, what: 'test' })}\n`)
    // A read-only standby copy: the root is made writable before it goes.
    fs.mkdirSync(path.join(R, 'machine', 'standby', 'copy'), { recursive: true })
    fs.writeFileSync(path.join(R, 'machine', 'standby', 'copy', 'f'), 'x')
    fs.chmodSync(path.join(R, 'machine', 'standby', 'copy', 'f'), 0o400)
    fs.chmodSync(path.join(R, 'machine', 'standby', 'copy'), 0o500)
    await until(() => [ours, outside, reused].every((p) => !!p.pid && alive(p.pid)))
    const r = sh('cleanup.sh', [R])
    expect(r.code, r.out).toBe(0)
    expect(r.out).toContain(`TERM pid ${ours.pid} `)
    expect(r.out).toContain(`LEFT ALONE (a recorded pid now another process's): pid ${reused.pid} `)
    expect(r.out).not.toContain(`pid ${outside.pid} `)
    await until(() => ended(ours))
    expect(ended(outside) || !alive(outside.pid!)).toBe(false)
    expect(ended(reused) || !alive(reused.pid!)).toBe(false)
    expect(fs.existsSync(R)).toBe(false)
  })
  it('cleanup.sh keeps the root and names a recorded process still running as recorded but no longer under it (it never signals it)', async () => {
    const base = tmp('clean-rec')
    const R = path.join(base, 'b2b-real')
    expect(sh('make-root.sh', [R, 'r']).code).toBe(0)
    const recorded = sleeper(os.tmpdir())
    await until(() => !!recorded.pid && tickOf(recorded.pid) !== null)
    fs.appendFileSync(path.join(R, 'run', 'pids.jsonl'), `${JSON.stringify({ pid: recorded.pid, tick: tickOf(recorded.pid!), what: 'test' })}\n`)
    const r = sh('cleanup.sh', [R])
    expect(r.code, r.out).toBe(3)
    expect(r.out).toContain(`LEFT ALONE (recorded and still running, but its cwd and program are not under ${R}): pid ${recorded.pid} `)
    expect(r.out).not.toContain(`TERM pid ${recorded.pid} `)
    expect(ended(recorded)).toBe(false)
    expect(fs.existsSync(R)).toBe(true)
  })
  it('cleanup.sh named through a symlink still finds its processes (/proc gives resolved paths), and KILLs one that ignores TERM, after the same checks', async () => {
    const base = tmp('clean-link')
    const R = path.join(base, 'b2b-real')
    expect(sh('make-root.sh', [R, 'r']).code).toBe(0)
    const link = path.join(base, 'via-link')
    fs.symlinkSync(R, link)
    // TERM ignored (kept across exec): only the KILL after 20 s ends it.
    const stubborn = spawn('/bin/sh', ['-c', "trap '' TERM; exec sleep 300"], { cwd: R, stdio: 'ignore', detached: true })
    procs.push(stubborn)
    await until(() => !!stubborn.pid && alive(stubborn.pid) && fs.readlinkSync(`/proc/${stubborn.pid}/exe`).endsWith('sleep'))
    const r = sh('cleanup.sh', [link])
    expect(r.code, r.out).toBe(0)
    expect(r.out).toContain(`TERM pid ${stubborn.pid} `)
    expect(r.out).toContain(`KILL pid ${stubborn.pid} `)
    await until(() => ended(stubborn))
    expect(fs.existsSync(R)).toBe(false)
  }, 60_000)
  it('cleanup.sh leaves a process under the root that started before it alone, names it, and keeps the root', async () => {
    const base = tmp('clean-old')
    const R = path.join(base, 'b2b-real')
    expect(sh('make-root.sh', [R, 'r']).code).toBe(0)
    const early = sleeper(R)
    await until(() => !!early.pid && alive(early.pid))
    // The root as if made after it: a start tick far ahead.
    fs.writeFileSync(path.join(R, 'run', 'started'), '999999999999\n')
    const r = sh('cleanup.sh', [R])
    expect(r.code, r.out).toBe(3)
    expect(r.out).toContain(`LEFT ALONE (under ${R} but started before the rehearsal, tick 999999999999): pid ${early.pid} `)
    expect(r.out).toContain(`cleanup: a process of the rehearsal is still there; ${R} kept`)
    expect(ended(early)).toBe(false)
    expect(fs.existsSync(R)).toBe(true)
  })
  it('cleanup.sh refuses a root it did not make, and a shallow one, and does nothing', () => {
    const base = tmp('clean-refuse')
    expect(sh('cleanup.sh', [base]).out).toContain('not a root this rehearsal made; nothing done')
    expect(sh('cleanup.sh', [base]).code).toBe(2)
    expect(sh('cleanup.sh', ['/']).code).toBe(2)
    expect(sh('cleanup.sh', ['/tmp']).code).toBe(2)
    expect(sh('cleanup.sh', ['']).code).toBe(2)
    expect(fs.existsSync(base)).toBe(true)
  })
  it('cleanup.sh --keep-root ends the processes and keeps the root', async () => {
    const base = tmp('clean-keep')
    const R = path.join(base, 'b2b-real')
    expect(sh('make-root.sh', [R, 'r']).code).toBe(0)
    const ours = sleeper(R)
    await until(() => !!ours.pid && alive(ours.pid))
    const r = sh('cleanup.sh', [R, '--keep-root'])
    expect(r.code, r.out).toBe(0)
    await until(() => ended(ours))
    expect(fs.existsSync(path.join(R, 'run', 'started'))).toBe(true)
  })
  it('snapshot.sh lists this account\'s Walnut-shaped processes outside the root, never one under it or under a folder it is told to leave out', async () => {
    const base = tmp('snap')
    const R = path.join(base, 'b2b-real')
    expect(sh('make-root.sh', [R, 'r']).code).toBe(0)
    const bin = path.join(base, 'bin')
    fs.mkdirSync(bin)
    fs.symlinkSync(execFileSync('sh', ['-c', 'command -v sleep'], { encoding: 'utf8' }).trim(), path.join(bin, 'walnut-prod-sim'))
    const prod = sleeper(os.tmpdir(), path.join(bin, 'walnut-prod-sim'))
    const ours = sleeper(R, path.join(bin, 'walnut-prod-sim'))
    const left = sleeper(path.join(base, 'bin'), path.join(bin, 'walnut-prod-sim'))
    await until(() => [prod, ours, left].every((p) => !!p.pid && alive(p.pid)))
    const out = sh('snapshot.sh', [R, path.join(base, 'bin')]).out
    const pids = out.split('\n').filter(Boolean).map((l) => Number(l.split(' ')[0]))
    expect(pids).toContain(prod.pid)
    expect(pids).not.toContain(ours.pid)
    expect(pids).not.toContain(left.pid)
    // <pid> <tick> <parents, nearest first> <program> <kind> <command>: this test process is the sleeper's parent.
    const line = out.split('\n').find((l) => l.startsWith(`${prod.pid} `))!
    const [p] = parseSnapshot(line)
    expect(p).toMatchObject({ pid: prod.pid, kind: 'service', cmd: `${path.join(bin, 'walnut-prod-sim')} 300` })
    expect(p!.chain[0]).toBe(process.pid)
    expect(p!.program).toBe(fs.realpathSync(execFileSync('sh', ['-c', 'command -v sleep'], { encoding: 'utf8' }).trim()))
  })
  it('snapshot.sh keeps a process whose argument holds a newline on one line', async () => {
    const base = tmp('snapnl')
    const R = path.join(base, 'b2b-real')
    const bin = path.join(base, 'bin')
    fs.mkdirSync(bin)
    fs.symlinkSync(execFileSync('sh', ['-c', 'command -v sh'], { encoding: 'utf8' }).trim(), path.join(bin, 'walnut-prod-sh'))
    const p = spawn(path.join(bin, 'walnut-prod-sh'), ['-c', 'sleep 300; :', 'one\ntwo'], { cwd: os.tmpdir(), stdio: 'ignore', detached: true })
    procs.push(p)
    await until(() => !!p.pid && alive(p.pid))
    const out = sh('snapshot.sh', [R]).out
    const line = out.split('\n').find((l) => l.startsWith(`${p.pid} `))
    expect(line).toMatch(/walnut-prod-sh -c sleep 300; : one two ?$/)
    expect(out.split('\n').some((l) => l === 'two')).toBe(false)
  })
  it('preflight.sh prints the facts the driver judges', () => {
    const out = sh('preflight.sh', [path.join(tmp('pre'), 'not', 'yet', 'b2b-real')]).out
    const f = parseFacts(out)
    for (const k of ['hostname', 'nproc', 'load1', 'mem_avail_kb', 'disk_avail_kb', 'root_exists', 'now_ms']) expect(f[k], k).toBeTruthy()
    expect(f.root_exists).toBe('no')
    // A root whose parent is not there yet: the disk of the nearest folder that is.
    expect(Number(f.disk_avail_kb)).toBeGreaterThan(0)
  })
})

describe('a daemon the world started is stopped even when its port is refused (review r1 finding 5: the check ran before its stop was kept)', () => {
  it('red: B\'s port check throws (a port outside a Mac plan\'s range) and the daemon\'s stop is already in the stops and the undo', async () => {
    const stops: Array<() => Promise<void>> = []
    const undo: Array<() => Promise<unknown>> = []
    let stopped = 0
    const stop = async () => { stopped++ }
    expect(() => keepDaemon(4822, stop, { stops, undo }, (port) => { throw new Error(`B's daemon: port ${port} is outside the plan's range`) })).toThrow(/outside the plan's range/)
    expect(stops).toEqual([stop])
    expect(undo).toEqual([stop])
    // The world's failed start runs its undo: the daemon is stopped.
    for (const u of undo.reverse()) await u()
    expect(stopped).toBe(1)
  })
  it('keeps the stop of a daemon whose port is fine, and of one with no check (not B, or not a Mac)', () => {
    const stops: Array<() => Promise<void>> = []
    const undo: Array<() => Promise<unknown>> = []
    keepDaemon(40000, async () => {}, { stops, undo }, () => {})
    keepDaemon(40001, async () => {}, { stops, undo })
    expect(stops).toHaveLength(2)
    expect(undo).toHaveLength(2)
  })
})
