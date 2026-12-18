/**
 * Who had the CPU in a starved stall (src/core/stall-recorder-top.ts): the ps
 * parser on both platforms' output and top's current-CPU frame, the command
 * names (never an argument, checked against a table of hostile command lines),
 * the rate limit and deadline, and the flight record that carries the sample
 * (or is written without it and followed by one line). The runner is a
 * stand-in except in the one test that runs this machine's real ps.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  commandName, parsePsTop, parseTopFrame, psCommand, takeTopSample, wantsTopSample, _topSampleForTest,
  TOP_MIN_GAP_MS, TOP_DEADLINE_MS, type TopRaw,
} from '../../src/core/stall-recorder-top.js'
import { startStallRecorder, stopStallRecorder, _recorderObserverForTest } from '../../src/core/stall-recorder.js'
import type { StallReport } from '../../src/core/event-loop-monitor.js'
import { log } from '../../src/logging/index.js'
import { MACHINE_STALL_RECORD_MESSAGE, STALL_RECORD_MESSAGE } from '../../src/core/stall-cause.js'

const SELF = 5000
/** Look like credentials; must never reach a parsed sample or a log line. */
const TOKEN = 'tok_FAKEa1b2c3d4e5f6'
const KEY = 'sk-test-FAKE0987654321'

// macOS `ps -Ao pcpu,rss,etime,pid,ppid,args -r`: decimal %CPU, RSS in KB.
const MAC_PS = [
  ' %CPU    RSS     ELAPSED   PID  PPID ARGS',
  ` 97.3 421888    02:13:45  4242     1 /Applications/Quiet Owl.app/Contents/MacOS/Quiet Owl --type=renderer --auth=${TOKEN}`,
  ` 64.0 102400       10:02  4310   812 /opt/homebrew/bin/python3 /Users/sam/jobs/crunch numbers.py --api-key ${KEY}`,
  ` 41.5 838860 01-03:04:05  ${SELF}   801 /usr/local/bin/node /Users/sam/app/dist/server.js --port 9999`,
  ` 22.0  51200       00:07  5001  ${SELF} /bin/zsh -c curl -H "Authorization: ${TOKEN}" https://example.test`,
  `  9.5  20480       00:03  5002  5001 /usr/bin/curl -H Authorization: ${TOKEN} https://example.test`,
  `  6.1  10240       00:01  5003  ${SELF} /opt/homebrew/bin/bun run /Users/sam/app/scripts/tidy.ts ${KEY}`,
  '  3.0   8192       45:00   900     1 /usr/sbin/mdworker_fake -s mdworker',
  '  1.2   4096       45:00   901     1 /Applications/Paper Lamp.app/Contents/Frameworks/Paper Lamp Helper (GPU).app/Contents/MacOS/Paper Lamp Helper (GPU) --type=gpu-process',
  '  0.4   2048       45:00   902     1 /usr/bin/ruby -e puts(1)',
  '  0.0   1024       00:00  5004  5001 ps -Ao pcpu,rss,etime,pid,ppid,args -r',
].join('\n')

// Linux `ps -eo pcpu,rss,etime,pid,ppid,args --sort=-pcpu`: lifetime %CPU, over 100 with no decimal.
const LINUX_PS = [
  '%CPU   RSS     ELAPSED   PID  PPID COMMAND',
  ' 452 1889168  04:07:05 43484 43448 owl-scanner --mode deep',
  ` 149 409465     00:35 ${SELF} 47905 /home/sam/.bun/bin/bun --max-old-space-size=2048 /srv/app/src/server.ts --secret ${TOKEN}`,
  ` 136 427026     04:12 16749 ${SELF} node /srv/app/web/node_modules/.bin/tsc --noEmit -p tsconfig.json`,
  ' 100  81988     00:02 16226 18849 /usr/bin/python3 -m pytest_fake -k slow',
  ' 7.0  20000     00:01 16227 16749 /bin/sh -c sleep 1',
  ' 2.0      0  10-01:00:00    31     2 [ksoftirqd/3]',
  ' 2.0   4000  10-01:00:00   1     0 /sbin/init splash',
].join('\n')

// Linux `top -b -n 2 -d 0.5 -w 512`: the second frame is the CPU over that half second.
const topFrame = (rows: Array<[pid: number, cpu: string]>) => [
  'top - 06:26:33 up 1 day,  7:59,  0 users,  load average: 73.67, 87.83, 83.24',
  'Tasks: 1159 total, 111 running, 738 sleeping,   0 stopped,   1 zombie',
  '',
  '    PID USER      PR  NI    VIRT    RES    SHR S  %CPU  %MEM     TIME+ COMMAND',
  ...rows.map(([pid, cpu]) => `${String(pid).padStart(7)} sam       20   0   15.8g   1.9g  47316 R ${cpu.padStart(5)}   0.3   0:20.47 owl`),
  '',
].join('\n')
const LINUX_TOP = topFrame([[43484, '452.0'], [SELF, '149.0'], [16749, '136.0'], [16226, '100.0']])
  + topFrame([[31, '310.5'], [16227, '95.0'], [43484, '12.0'], [SELF, '3.0'], [16749, '0.0']])

describe('parsePsTop', () => {
  it('reads macOS ps: top by CPU, MB, elapsed, command names, own processes', () => {
    const s = parsePsTop(MAC_PS, SELF)
    expect(s.source).toBe('ps')
    expect(s.top).toHaveLength(8)
    expect(s.top[0]).toEqual({ cpu: 97.3, rssMb: 412, etime: '02:13:45', pid: 4242, cmd: 'Quiet Owl' })
    // A script path with a space is cut at the space, and the cut word is no script file.
    expect(s.top[1].cmd).toBe('python3')
    expect(s.top[2]).toMatchObject({ cmd: 'node server.js', own: 'self', etime: '01-03:04:05', rssMb: 819 })
    expect(s.top[3]).toMatchObject({ cmd: 'zsh -c', own: 'child' })
    expect(s.top[4]).toMatchObject({ cmd: 'curl', own: 'descendant' })
    expect(s.top[5]).toMatchObject({ cmd: 'bun tidy.ts', own: 'child' })
    expect(s.top[6].cmd).toBe('mdworker_fake')
    expect(s.top[7].cmd).toBe('Paper Lamp Helper (GPU)')
    expect(s.top.some((p) => 'own' in p && p.own === undefined)).toBe(false)
    // Over 5%: the six from 97.3 down to 6.1.
    expect(s.busyCount).toBe(6)
    expect(s.busyCpuPct).toBe(240.4)
  })

  it('reads Linux ps alone: lifetime %CPU, the server by pid, a kernel thread whole', () => {
    const s = parsePsTop(LINUX_PS, SELF)
    expect(s.source).toBe('ps')
    expect(s.top.map((p) => p.cmd)).toEqual(['owl-scanner', 'bun server.ts', 'node', 'python3 -m pytest_fake', 'sh -c', '[ksoftirqd/3]', 'init'])
    expect(s.top[0]).toEqual({ cpu: 452, rssMb: 1845, etime: '04:07:05', pid: 43484, cmd: 'owl-scanner' })
    expect(s.top[1].own).toBe('self')
    expect(s.top[2].own).toBe('child')
    expect(s.top[4].own).toBe('descendant')
    expect(s.busyCount).toBe(5)
    expect(s.busyCpuPct).toBe(844)
  })

  it('takes Linux current CPU from top\'s last frame, the rest of each row from ps', () => {
    const cpu = parseTopFrame(LINUX_TOP)
    expect(cpu.get(31)).toBe(310.5)
    expect(cpu.get(43484)).toBe(12)
    expect(cpu.has(16226)).toBe(false)
    const s = parsePsTop(LINUX_PS, SELF, cpu)
    expect(s.source).toBe('top')
    expect(s.top.slice(0, 4).map((p) => [p.cmd, p.cpu])).toEqual([['[ksoftirqd/3]', 310.5], ['sh -c', 95], ['owl-scanner', 12], ['bun server.ts', 3]])
    expect(s.top[0]).toMatchObject({ pid: 31, rssMb: 0, etime: '10-01:00:00' })
    expect(s.busyCount).toBe(3)
    expect(s.busyCpuPct).toBe(417.5)
    // No frame (top missing or failed): ps's own figure.
    expect(parsePsTop(LINUX_PS, SELF, parseTopFrame('')).source).toBe('ps')
  })

  it('has a ps for macOS and Linux and none elsewhere', () => {
    expect(psCommand('darwin')).toEqual({ cmd: 'ps', args: ['-Ao', 'pcpu,rss,etime,pid,ppid,args', '-r'] })
    expect(psCommand('linux')).toEqual({ cmd: 'ps', args: ['-eo', 'pcpu,rss,etime,pid,ppid,args', '--sort=-pcpu'] })
    expect(psCommand('win32')).toBeNull()
  })
})

describe('command names never carry an argument', () => {
  const X = 'ZQSECRETQZ'
  // Every argument holds the marker, except a script file's own name and a module (which are kept).
  const HOSTILE: Array<[args: string, cmd: string]> = [
    [`/bin/bash -ec GH_TOKEN=${X} gh release ${X}`, 'bash -e'],
    [`/bin/sh -xc ${X}`, 'sh -c'],
    [`bash -lc curl -H ${X}`, 'bash -c'],
    [`sh -c "curl -H 'Authorization: Bearer ${X}'"`, 'sh -c'],
    [`php -r $k="${X}";`, 'php -r'],
    [`node -pe process.env.${X}`, 'node -p'],
    [`node --eval ${X}`, 'node --eval'],
    [`node --print=${X}`, 'node --print'],
    [`perl -ne print ${X}`, 'perl -e'],
    [`fish -C 'set -x TOKEN ${X}'`, 'fish -C'],
    [`osascript -e ${X}`, 'osascript -e'],
    [`python3 -c "import os; print('${X}')"`, 'python3 -c'],
    [`python3 -E -c ${X}`, 'python3 -E'],
    [`node https://host.test/s.js?token=${X}`, 'node s.js'],
    [`python3 https://host.test/x.py#${X} ${X}`, 'python3 x.py'],
    [`node https://host.test/${X}`, 'node'],
    [`deno run https://${X}.test/serve`, 'deno'],
    [`node -r ${X}/register job.js`, 'node -r'],
    [`node --require /${X}/hook.js app.js ${X}`, 'node app.js'],
    [`node --import=${X} app.mjs`, 'node app.mjs'],
    [`node --max-old-space-size=${X} ${X}`, 'node'],
    [`python3 -W ${X} train.py ${X}`, 'python3 train.py'],
    [`python3 -X ${X} -c ${X}`, 'python3 -c'],
    [`python3 -m module ${X}`, 'python3 -m module'],
    [`python3 -mhttp.server ${X}`, 'python3 -m http.server'],
    [`python3 -m ${X}/x`, 'python3'],
    [`perl -I /${X}/lib x.pl ${X}`, 'perl x.pl'],
    [`bash --rcfile /${X}/x -i ${X}`, 'bash'],
    [`bash -o ${X} -c ${X}`, 'bash -c'],
    [`/usr/bin/ruby /tmp/${X}`, 'ruby'],
    [`bun x ${X}`, 'bun'],
    [`bun run ${X}`, 'bun'],
    [`env VAR=${X} owl-tool ${X}`, 'env'],
    [`curl https://u:${X}@host.test/?t=${X}`, 'curl'],
    [`/usr/bin/owl-tool ${X} --flag=${X}`, 'owl-tool'],
    [`/usr/bin/lldb ${X} Foo.app/Contents/MacOS/Foo`, 'lldb'],
    [`/usr/bin/owl-tool --open=/Applications/${X}.app/Contents/MacOS/${X}`, 'owl-tool'],
    [`/Applications/Quiet Owl.app/Contents/MacOS/Other ${X}`, 'Quiet'],
    [`${X}=1 owl-tool`, '?'],
    [`postgres: ${X} db [local]`, 'postgres:'],
    // Walnut's own executable runs scripts too; any other word after it is no script file.
    [`/private/var/folders/xx/yyyy/T/open-walnut-stage.1.2/dist-bin/walnut-darwin-arm64 tools call ${X} '{"t":"${X}"}'`, 'walnut-darwin-arm64'],
    [`/opt/walnut/dist-bin/walnut-linux-x64 /${X}/${X}`, 'walnut-linux-x64'],
    [`walnut --token=${X} /srv/${X}/job.js`, 'walnut job.js'],
    // A line COLUMNS cut: the last word is half a word, no script file.
    [`/usr/bin/node /srv/app/${'a'.repeat(600)}/${X}.js`.slice(0, 480), 'node'],
  ]
  /** An executable (or '?') and at most one more word: a one-letter flag, --eval/--print, -m module, or a script file. */
  const SHAPE = /^(\?|[\w.+@:-]{1,64}( (-[A-Za-z]|--eval|--print|--command|-m [\w.]{1,64}|[\w.+@-]{1,64}))?)$/

  it.each(HOSTILE)('%s', (args, cmd) => {
    const got = commandName(args)
    expect(got).toBe(cmd)
    expect(got).not.toContain(X)
    expect(got).toMatch(SHAPE)
  })

  it('a whole ps of hostile lines leaves no marker anywhere in the sample', () => {
    const ps = ['  PID ARGS', ...HOSTILE.map(([args], i) => ` ${(90 - i).toFixed(1)}  1024  00:01  ${7000 + i}  1 ${args}`)].join('\n')
    const s = parsePsTop(ps, SELF, undefined, HOSTILE.length)
    expect(s.top).toHaveLength(HOSTILE.length)
    expect(JSON.stringify(s)).not.toContain(X)
    for (const p of s.top) expect(p.cmd).toMatch(SHAPE)
  })

  // 2026-12-14: a flight record named the server's own embedding worker only "walnut-darwin-arm64".
  it('names the server\'s own worker by its script, as macOS ps prints it with COLUMNS=512', () => {
    const stage = '/private/var/folders/xx/yyyy/T/open-walnut-stage.1797245477.22474'
    const ps = [
      ' %CPU    RSS     ELAPSED   PID  PPID ARGS',
      ` 88.0 512000       03:10  5100  ${SELF} ${stage}/dist-bin/walnut-darwin-arm64 ${stage}/runtime/0.6.48-ec63823367f7/dist/lib/hybrid-search/embed-worker.js`,
    ].join('\n')
    const s = parsePsTop(ps, SELF)
    expect(s.top).toEqual([{ cpu: 88, rssMb: 500, etime: '03:10', pid: 5100, cmd: 'walnut-darwin-arm64 embed-worker.js', own: 'child' }])
    expect(JSON.stringify(s)).not.toContain('open-walnut-stage')
    expect(JSON.stringify(s)).not.toContain('0.6.48')
  })

  // scripts/build-binary.mjs builds a musl executable for each Linux arch too.
  it.each(['walnut-darwin-arm64', 'walnut-darwin-x64', 'walnut-linux-arm64', 'walnut-linux-x64', 'walnut-linux-x64-musl', 'walnut-linux-arm64-musl'])('names %s\'s worker by its script', (exe) => {
    expect(commandName(`/opt/walnut/dist-bin/${exe} /opt/walnut/runtime/dist/lib/hybrid-search/embed-worker.js`)).toBe(`${exe} embed-worker.js`)
  })

  it('names bundles, kernel threads and plain interpreters', () => {
    expect(commandName('/Applications/Quiet Owl.app/Contents/MacOS/Quiet Owl')).toBe('Quiet Owl')
    expect(commandName('[kworker/u16:2-events_unbound]')).toBe('[kworker/u16:2-events_unbound]')
    expect(commandName('node --inspect=0 /a/b/job.mjs --flag x')).toBe('node job.mjs')
    expect(commandName('deno run --allow-net /x/serve.ts')).toBe('deno serve.ts')
    expect(commandName('python3 -u /srv/jobs/train.py')).toBe('python3 train.py')
    expect(commandName('bash')).toBe('bash')
    expect(commandName('')).toBe('?')
  })
})

describe('wantsTopSample', () => {
  it('is starved, or load over the cores', () => {
    expect(wantsTopSample({ verdict: 'starved', load1: 2, cores: 14 })).toBe(true)
    expect(wantsTopSample({ verdict: 'cpu', load1: 96, cores: 14 })).toBe(true)
    expect(wantsTopSample({ verdict: 'cpu', load1: 14, cores: 14 })).toBe(false)
    expect(wantsTopSample(undefined)).toBe(false)
  })
})

describe('takeTopSample', () => {
  afterEach(() => { _topSampleForTest() })

  it('runs at most once every 10 s on the monotonic clock, sharing the sample inside that gap', async () => {
    const run = vi.fn(async (): Promise<TopRaw> => ({ ps: MAC_PS }))
    _topSampleForTest({ run })
    const t = 1_000_000
    const a = takeTopSample(t)
    const b = takeTopSample(t + TOP_MIN_GAP_MS - 1)
    expect(b).toBe(a)
    expect(run).toHaveBeenCalledTimes(1)
    const v = await a.promise
    expect(a.done).toBe(true)
    expect(v?.top[0].cmd).toBe('Quiet Owl')
    expect(v?.source).toBe('ps')
    expect(Number.isNaN(Date.parse(v!.at))).toBe(false)
    takeTopSample(t + TOP_MIN_GAP_MS)
    expect(run).toHaveBeenCalledTimes(2)
  })

  it('has a deadline under the gap, so two samples never overlap', () => {
    expect(TOP_DEADLINE_MS).toBe(8_000)
    expect(TOP_DEADLINE_MS).toBeLessThan(TOP_MIN_GAP_MS)
  })

  it('gives up at the deadline on a runner that never answers, and never rejects', async () => {
    _topSampleForTest({ run: () => new Promise(() => {}), deadlineMs: 50 })
    const p = takeTopSample()
    expect(p.done).toBe(false)
    expect(await p.promise).toBeNull()
    expect(p.done).toBe(true)
  })

  it('turns a runner that throws or fails into no sample', async () => {
    _topSampleForTest({ run: () => { throw new Error('no ps') } })
    expect(await takeTopSample(1).promise).toBeNull()
    _topSampleForTest({ run: async () => { throw new Error('ps failed') } })
    expect(await takeTopSample(2).promise).toBeNull()
    _topSampleForTest({ run: async () => ({ ps: 'not ps output' }) })
    expect(await takeTopSample(3).promise).toBeNull()
    _topSampleForTest({ run: async () => ({ ps: null, top: LINUX_TOP }) })
    expect(await takeTopSample(4).promise).toBeNull()
  })

  it.runIf(psCommand() !== null)('reads this machine\'s real ps (and top on Linux) off the loop', async () => {
    _topSampleForTest({ deadlineMs: 10_000 })
    const v = await takeTopSample().promise
    expect(v).not.toBeNull()
    expect(['top', 'ps']).toContain(v!.source)
    expect(v!.top.length).toBeGreaterThan(0)
    expect(v!.top.length).toBeLessThanOrEqual(8)
    for (const p of v!.top) {
      expect(Number.isFinite(p.cpu)).toBe(true)
      expect(p.cmd.length).toBeGreaterThan(0)
    }
  })
})

describe('the flight record names who had the CPU', () => {
  let dir: string
  const warns: Array<[string, Record<string, unknown>]> = []
  const mono = () => Number(process.hrtime.bigint()) / 1e6
  // Counters alone read starved: 5 ms of thread CPU in a 4 s window, preempted 900 times.
  const starvedHold = {
    windowMs: 4_000, mainCpuMs: 5, mainSysMs: 1, mainCpuSource: 'thread', procCpuMs: 6, majorFaults: 0, minorFaults: 3,
    invCtxSwitches: 900, volCtxSwitches: 0, gcMs: 0, gcCount: 0, gcMaxMs: 0, gcMajor: 0, rssMb: 300, heapUsedMb: 80,
    heapTotalMb: 120, externalMb: 5, arrayBuffersMb: 1, load1: 96, cores: 14, freeMemMb: 158, verdict: 'starved',
  }
  // Walnut's own code on a quiet machine: 3.8 s of thread CPU in the 4 s window.
  const cpuHold = { ...starvedHold, mainCpuMs: 3_800, procCpuMs: 3_850, invCtxSwitches: 10, volCtxSwitches: 40, load1: 4, verdict: 'cpu' }

  const report = (hold: Record<string, unknown>, agoMs = 0): StallReport => {
    const due = mono() - 3_000
    return {
      lateByMs: 3_000, holdStartMono: due - 1_000, dueMono: due, holdEndMono: due + 3_000, wallNow: Date.now() - agoMs,
      suspectSection: null, hold,
    } as StallReport
  }
  const records = () => warns.filter(([m]) => (m === STALL_RECORD_MESSAGE || m === MACHINE_STALL_RECORD_MESSAGE)).map(([, d]) => d)
  const followUps = () => warns.filter(([m]) => m === 'event-loop stall top processes').map(([, d]) => d)
  const until = async (ok: () => boolean, ms = 5_000) => {
    for (let t = 0; t < ms && !ok(); t += 10) await new Promise((r) => setTimeout(r, 10))
  }
  /** The fixture's server is this process. */
  const macPsHere = () => MAC_PS.replaceAll(String(SELF), String(process.pid))

  const start = (systemContext = true) => startStallRecorder({ force: true, dir, profile: false, systemContext })

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stall-top-'))
    warns.length = 0
    vi.spyOn(log.web, 'warn').mockImplementation((msg: string, data?: Record<string, unknown>) => { warns.push([msg, data ?? {}]) })
    vi.spyOn(log.web, 'info').mockImplementation(() => {})
  })

  afterEach(async () => {
    await stopStallRecorder()
    _topSampleForTest()
    vi.restoreAllMocks()
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('a starved record carries the top processes in the record line itself', async () => {
    const run = vi.fn(async (): Promise<TopRaw> => ({ ps: macPsHere() }))
    _topSampleForTest({ run })
    await start()
    _recorderObserverForTest().reported(report(starvedHold))
    await until(() => records().length > 0)
    const rec = records()[0]
    expect((rec.hold as { verdict: string }).verdict).toBe('starved')
    const top = rec.topCpu as { source: string; top: Array<{ cmd: string; own?: string }>; busyCount: number; busyCpuPct: number }
    expect(top.source).toBe('ps')
    expect(top.top[0].cmd).toBe('Quiet Owl')
    expect(top.top.find((p) => p.own === 'self')?.cmd).toBe('node server.js')
    expect(top.busyCount).toBe(6)
    expect(run).toHaveBeenCalledTimes(1)
    expect(followUps()).toHaveLength(0)
    // Argument lists never reach the log.
    const logged = JSON.stringify(warns)
    expect(logged).not.toContain(TOKEN)
    expect(logged).not.toContain(KEY)
  })

  it('a record that is neither starved nor overloaded starts no child', async () => {
    const run = vi.fn(async (): Promise<TopRaw> => ({ ps: MAC_PS }))
    _topSampleForTest({ run })
    await start()
    _recorderObserverForTest().reported(report(cpuHold))
    await until(() => records().length > 0)
    expect((records()[0].hold as { verdict: string }).verdict).toBe('cpu')
    expect(records()[0].topCpu).toBeUndefined()
    expect(run).not.toHaveBeenCalled()
  })

  it('a recorder without system context starts no child, even for a starved record', async () => {
    const run = vi.fn(async (): Promise<TopRaw> => ({ ps: MAC_PS }))
    _topSampleForTest({ run })
    await start(false)
    _recorderObserverForTest().reported(report(starvedHold))
    await until(() => records().length > 0)
    expect((records()[0].hold as { verdict: string }).verdict).toBe('starved')
    expect(records()[0].topCpu).toBeUndefined()
    expect(run).not.toHaveBeenCalled()
  })

  it('many starved records in 10 s start one sample', async () => {
    const run = vi.fn(async (): Promise<TopRaw> => ({ ps: LINUX_PS, top: LINUX_TOP }))
    _topSampleForTest({ run })
    await start()
    for (let i = 0; i < 5; i++) _recorderObserverForTest().reported(report(starvedHold))
    await until(() => records().length === 5)
    expect(records()).toHaveLength(5)
    expect(run).toHaveBeenCalledTimes(1)
    expect(records().every((r) => (r.topCpu as { source: string; top: unknown[] }).source === 'top')).toBe(true)
  })

  it('a runner that never answers leaves the record written without it, and nothing after', async () => {
    _topSampleForTest({ run: () => new Promise(() => {}), deadlineMs: 400 })
    await start()
    _recorderObserverForTest().reported(report(starvedHold))
    await until(() => records().length > 0)
    expect(records()).toHaveLength(1)
    expect(records()[0].topCpu).toBeUndefined()
    // Inside the 10 s gap this is the record's own sample: wait for it to give up.
    expect(await takeTopSample().promise).toBeNull()
    expect(followUps()).toHaveLength(0)
  })

  it('a sample back after its records follows as ONE line naming every holdStart', async () => {
    let answer!: (raw: TopRaw) => void
    _topSampleForTest({ run: () => new Promise((r) => { answer = r }) })
    await start()
    for (let i = 0; i < 3; i++) _recorderObserverForTest().reported(report(starvedHold, i * 1_000))
    await until(() => records().length === 3)
    expect(records().every((r) => r.topCpu === undefined)).toBe(true)
    // Answered only once every record is written.
    answer({ ps: macPsHere() })
    const shared = takeTopSample()
    await shared.promise
    await until(() => followUps().length > 0)
    expect(followUps()).toHaveLength(1)
    const line = followUps()[0]
    expect(line.holdStarts).toEqual(records().map((r) => r.holdStart))
    expect((line.topCpu as { top: Array<{ cmd: string }> }).top[0].cmd).toBe('Quiet Owl')
    expect(JSON.stringify(line)).not.toContain(TOKEN)
  })
})
