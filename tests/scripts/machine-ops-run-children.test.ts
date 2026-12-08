/**
 * Mac run c7a0ba: B's daemon ran the standby copy's `walnut-rehearsal standby receive` 24 times with an env stripped of Walnut's own
 * variables (daemon-standalone.ts plainChildEnv). Each bun of it chose the daemon dir from the defaults and stat'ed the production's
 * /private/tmp/open-walnut (the sandbox denied it), and none was in the run's pid list (2 pids: the agent and the daemon), so the
 * denials counted as no process of the run.
 *  - machine-ops.ts walnutProgram: the walnut program a machine's bin holds pins its machine's daemon dir (and on B the Mac shape's
 *    env) where the caller's env has none, and records its own pid with the run's;
 *  - descendantsOf and recordDescendants: the agent records every process below the run's records as it runs, so C0's pid list
 *    (run-pids.sh lists every record) holds the children that ended before it.
 * Synthetic data only (made-up pids and paths).
 */
import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { descendantsOf, procNames, recordDescendants, walnutProgram } from '../../scripts/leader-switch/machine-ops.js'
import { LSOF_RECORDER } from '../../scripts/leader-switch/mac-proc.js'
import { guardedPath } from '../setup/exec-guard.js'

const REPO = path.resolve(import.meta.dirname, '../..')
const dirs: string[] = []
const saved = process.env.WALNUT_REHEARSAL_PIDS
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true })
  if (saved === undefined) delete process.env.WALNUT_REHEARSAL_PIDS
  else process.env.WALNUT_REHEARSAL_PIDS = saved
})
const tmp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'mrc-')); dirs.push(d); return d }

describe('the walnut program pins the run\'s own places for a caller whose env has none', () => {
  /** The program with /bin/sh as its "bun" and a script that prints what the CLI would read. */
  const program = (pin: Record<string, string>) => {
    const d = tmp()
    const cli = path.join(d, 'cli.sh')
    fs.writeFileSync(cli, 'echo "dir=${WALNUT_DAEMON_DIR:-none} offline=${WALNUT_REHEARSAL_OFFLINE:-none} pid=$$ args=$*"\n')
    const p = path.join(d, 'walnut-rehearsal')
    fs.writeFileSync(p, walnutProgram('/bin/sh', cli, pin), { mode: 0o755 })
    return { d, p }
  }
  const run = (p: string, env: Record<string, string>, args: string[] = ['standby', 'receive', 'apply']) =>
    spawnSync(p, args, { env: { PATH: guardedPath([], '/usr/bin:/bin'), ...env }, encoding: 'utf8' }).stdout.trim()

  it('red: with no WALNUT_DAEMON_DIR (B\'s daemon strips it) the machine\'s own daemon dir and B\'s env are set; a caller\'s own value is kept', () => {
    const { p } = program({ WALNUT_DAEMON_DIR: "/private/tmp/wrb-x/machine/daemon it's", WALNUT_REHEARSAL_OFFLINE: '1' })
    expect(run(p, {})).toMatch(/^dir=\/private\/tmp\/wrb-x\/machine\/daemon it's offline=1 pid=\d+ args=standby receive apply$/)
    expect(run(p, { WALNUT_DAEMON_DIR: '/elsewhere' })).toMatch(/^dir=\/elsewhere offline=1 /)
  })
  it('red: with the run\'s pid record pinned, the program records its own pid there (the pid the CLI runs as: exec keeps it)', () => {
    const rec = path.join(tmp(), 'pids.jsonl')
    const { p } = program({ WALNUT_DAEMON_DIR: '/r/d', WALNUT_REHEARSAL_PIDS: rec })
    const pid = Number(/pid=(\d+)/.exec(run(p, {}))![1])
    const lines = fs.readFileSync(rec, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { pid: number; what: string })
    // Its names as the sandbox log may name it: the shell it starts as, then what it execs (review r3 #4).
    expect(lines).toEqual([{ pid, what: 'walnut-program', name: 'sh' }])
    expect(walnutProgram('/private/tmp/wrb-x/bin/bun', '/x/cli.ts', { WALNUT_REHEARSAL_PIDS: rec })).toContain(`printf '{"pid":%s,"what":"walnut-program","name":"sh,bun"}\\n' "$$"`)
  })
  it('refuses a pin that is no variable name', () => {
    expect(() => walnutProgram('/bin/sh', '/x', { 'A;B': '1' })).toThrow(/not a variable name/)
  })
})

describe('every process below the run\'s records is the run\'s', () => {
  const rows = [
    { pid: 10, ppid: 1, start: 100 }, // B's daemon, recorded
    { pid: 11, ppid: 10, start: 110 }, // a host_exec job shell
    { pid: 12, ppid: 11, start: 111 }, // its bun (the standby copy's CLI)
    { pid: 13, ppid: 12, start: 112 },
    { pid: 20, ppid: 1, start: 200 }, // a pid recorded once, now another process (its start differs)
    { pid: 21, ppid: 20, start: 210 },
    { pid: 30, ppid: 1, start: 300 }, // the person's own work
  ]
  it('red: follows every generation from a record that is still the process recorded, never from a reused pid', () => {
    expect(descendantsOf(rows, new Map([[10, 100], [20, 199]])).map((r) => r.pid).sort()).toEqual([11, 12, 13])
    expect(descendantsOf(rows, new Map([[10, null]]))).toEqual([])
    expect(descendantsOf(rows, new Map([[10, 100]]), new Set([11])).map((r) => r.pid).sort()).toEqual([12, 13])
  })
  it('red: a pid recorded before as another process (another start, or none: a walnut program\'s own line) is recorded again as the process it is now (review r3 #4)', () => {
    expect(descendantsOf(rows, new Map([[10, 100], [12, 50]])).map((r) => r.pid).sort()).toEqual([11, 12, 13])
    expect(descendantsOf(rows, new Map([[10, 100], [12, null]])).map((r) => r.pid).sort()).toEqual([11, 12, 13])
    // The same process already recorded is not.
    expect(descendantsOf(rows, new Map([[10, 100], [12, 111]])).map((r) => r.pid).sort()).toEqual([11, 13])
  })
  it('red: recordDescendants appends each new one once, with its start key and parent, to the run\'s record (C0 then lists it)', () => {
    const d = tmp()
    const rec = path.join(d, 'pids.jsonl')
    fs.writeFileSync(rec, `${JSON.stringify({ pid: 10, tick: 100, what: 'daemon' })}\n`)
    process.env.WALNUT_REHEARSAL_PIDS = rec
    expect(recordDescendants(() => rows)).toBe(3)
    expect(recordDescendants(() => rows)).toBe(0)
    const lines = fs.readFileSync(rec, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { pid: number; tick: number; what: string; ppid?: number })
    expect(lines.filter((l) => l.what === 'descendant').map((l) => [l.pid, l.tick, l.ppid])).toEqual([[11, 110, 10], [12, 111, 11], [13, 112, 12]])
    // A process list that cannot be read records nothing and does not throw.
    expect(recordDescendants(() => { throw new Error('ps did not run') })).toBe(0)
  })
})

// Review r2 M1: the agent lists processes every 2 s through its ps client (on a Mac the root's ps-client.ts, run by psbin/ps) and
// reads paths with lsof; each run was recorded as a descendant, so the pid list grew by one or two pids every pass, and a pid the
// Mac reused later for another process made that process's denials the run's.
describe('the agent\'s own checks are no descendants of the run (review r2 M1)', () => {
  const savedPs = process.env.WALNUT_PS_PROGRAM
  afterEach(() => { if (savedPs === undefined) delete process.env.WALNUT_PS_PROGRAM; else process.env.WALNUT_PS_PROGRAM = savedPs })
  const R = '/private/tmp/wrb-1a2b3c'
  const me = process.pid
  // The agent's record keeps what it wrote in this process (by pid and start): each test takes pids and a start of its own.
  const rowsAt = (o: number, t: number) => [
    { pid: me, ppid: 1, start: t, cmd: `${R}/bin/bun ${R}/code/scripts/leader-switch/machine-agent.ts` },
    // The agent's own process list: psbin/ps (a /bin/sh script), then the bun of ps-client.ts it execs (the same pid), and what
    // runs below it.
    { pid: 41 + o, ppid: me, start: 141, cmd: `/bin/sh ${R}/psbin/ps -ax -o pid= -o ppid= -o lstart= -o uid= -o tty= -o command=` },
    { pid: 42 + o, ppid: me, start: 142, cmd: `/usr/bin/env BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 ${R}/bin/bun ${R}/code/scripts/leader-switch/real/mac/ps-client.ts ${R}/run/ps.sock -ax` },
    { pid: 43 + o, ppid: me, start: 143, cmd: `${R}/bin/bun ${R}/code/scripts/leader-switch/real/mac/ps-client.ts ${R}/run/ps.sock -o lstart= -p ${me}` },
    { pid: 44 + o, ppid: 43 + o, start: 144, cmd: `${R}/bin/bun --child` },
    // Its lsof runs: through lsofCall's /bin/sh (which records the pid apart, in run/check-pids), and lsof itself.
    { pid: 45 + o, ppid: me, start: 145, cmd: `/bin/sh -c ${LSOF_RECORDER} ${R}/run/check-pids /usr/sbin/lsof -a -p 10 -d cwd,txt -Fpfn` },
    { pid: 46 + o, ppid: me, start: 146, cmd: '/usr/sbin/lsof -a -p 10 -d cwd,txt -Fpfn' },
    // The run's own work below the agent: a host_exec job and what it runs, a ps and a ps client included (the job's, not the agent's).
    { pid: 50 + o, ppid: me, start: 150, cmd: '/bin/sh -c sh prepare.sh' },
    { pid: 51 + o, ppid: 50 + o, start: 151, cmd: `/bin/sh ${R}/psbin/ps -p 50` },
    { pid: 52 + o, ppid: 50 + o, start: 152, cmd: '/usr/sbin/lsof -p 50' },
    { pid: 53 + o, ppid: me, start: 153, cmd: `${R}/bin/bun ${R}/code/src/cli.ts standby receive` },
  ]
  const recordOf = (t: number) => {
    const rec = path.join(tmp(), 'pids.jsonl')
    fs.writeFileSync(rec, `${JSON.stringify({ pid: me, tick: t, what: 'agent' })}\n`)
    process.env.WALNUT_REHEARSAL_PIDS = rec
    process.env.WALNUT_PS_PROGRAM = `${R}/psbin/ps`
    return rec
  }
  const lines = (rec: string) => fs.readFileSync(rec, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { pid: number; tick: number; what: string; name?: string; ppid?: number })
  it('red: the agent\'s ps client and lsof runs, and what runs below them, are not recorded; the run\'s own ps and lsof below a job are', () => {
    const rows = rowsAt(7000, 100)
    const rec = recordOf(100)
    recordDescendants(() => rows)
    expect(lines(rec).filter((l) => l.what === 'descendant').map((l) => l.pid - 7000).sort((a, b) => a - b)).toEqual([50, 51, 52, 53])
    // descendantsOf takes the same rule as its own argument.
    expect(descendantsOf(rows, new Map([[me, 100]]), new Set(), (r) => r.pid === 7050).map((r) => r.pid - 7000).sort((a, b) => a - b)).toEqual([41, 42, 43, 44, 45, 46, 53])
  })
  it('red: each descendant record names its program as the sandbox log names a process (its file name; a shell or env script\'s own too), and a record\'s own names are written once as ps shows them', () => {
    const rows = rowsAt(8000, 101)
    const rec = recordOf(101)
    recordDescendants(() => rows)
    recordDescendants(() => rows)
    const all = lines(rec)
    const named = (pid: number, what: string) => all.filter((l) => l.pid === pid && l.what === what).map((l) => l.name)
    expect(named(8053, 'descendant')).toEqual(['bun'])
    expect(named(8050, 'descendant')).toEqual(['sh'])
    expect(named(8051, 'descendant')).toEqual(['sh,ps'])
    // The agent's own record (written without a name) gets one line naming it, once.
    expect(named(me, 'seen')).toEqual(['bun'])
    // A record whose program changed since (a fork that then ran exec) gets its new name too.
    recordDescendants(() => rows.map((r) => (r.pid === 8053 ? { ...r, cmd: `${R}/machine/daemon/bin/walnut-core --x` } : r)))
    expect(lines(rec).filter((l) => l.pid === 8053).map((l) => [l.what, l.name])).toEqual([['descendant', 'bun'], ['seen', 'walnut-core']])
    // env's own variables are not names; a flag is not the script.
    expect(procNames(`/usr/bin/env BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 ${R}/bin/bun ${R}/x.ts`)).toBe('env,bun')
    expect(procNames('/bin/sh -c sh prepare.sh')).toBe('sh')
    expect(procNames('/Applications/Code Helper.app/x')).toBe('Code')
    expect(procNames('')).toBe('')
  })
})

describe('a process of the run that ended is recorded as gone, with the second the agent saw it gone (review r3 #6)', () => {
  it('red: a recorded process no longer listed, or whose pid is now another process, gets one gone line with its end second; one still running gets none', () => {
    const rec = path.join(tmp(), 'pids.jsonl')
    fs.writeFileSync(rec, `${JSON.stringify({ pid: 9100, tick: 900, what: 'daemon' })}\n`)
    process.env.WALNUT_REHEARSAL_PIDS = rec
    const all = [{ pid: 9100, ppid: 1, start: 900, cmd: '/x/daemon-darwin-arm64 --start' }, { pid: 9101, ppid: 9100, start: 901, cmd: '/x/bun a' }, { pid: 9102, ppid: 9100, start: 902, cmd: '/x/bun b' }]
    recordDescendants(() => all)
    const t0 = Math.floor(Date.now() / 1000)
    // 9101 ended; 9102's pid is another process now (its start differs).
    recordDescendants(() => [all[0]!, { ...all[2]!, start: 999 }])
    recordDescendants(() => [all[0]!])
    const gone = fs.readFileSync(rec, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { pid: number; tick: number; what: string; end?: number }).filter((l) => l.what === 'gone' && l.pid >= 9100 && l.pid < 9200)
    expect(gone.map((l) => [l.pid, l.tick]).sort()).toEqual([[9101, 901], [9102, 902], [9102, 999]])
    for (const g of gone) expect(g.end! - t0).toBeGreaterThanOrEqual(0)
  })
})

describe('the descendant record never ends the agent (review r1 B3)', () => {
  it('red: a record file that cannot be written costs one log line, never an exception', () => {
    const d = tmp()
    // A record the agent can read but not append to (read-only): the append fails (EACCES).
    const rec = path.join(d, 'pids.jsonl')
    fs.writeFileSync(rec, `${JSON.stringify({ pid: 10, tick: 100, what: 'daemon' })}\n`)
    fs.chmodSync(rec, 0o400)
    process.env.WALNUT_REHEARSAL_PIDS = rec
    const logged: string[] = []
    const was = console.error
    console.error = (...a: unknown[]) => { logged.push(a.join(' ')) }
    try {
      expect(() => recordDescendants(() => [{ pid: 10, ppid: 1, start: 100 }, { pid: 51, ppid: 10, start: 510 }])).not.toThrow()
    } finally { console.error = was }
    expect(logged).toEqual([expect.stringMatching(/^machine-agent: the descendant record failed: /)])
  })
})

describe('the rehearsal wires both in', () => {
  const read = (f: string) => fs.readFileSync(path.join(REPO, f), 'utf8')
  it('red: every machine\'s walnut program pins its daemon dir, B\'s also the Mac shape\'s env and the pid record; the agent records descendants as it runs', () => {
    expect(read('scripts/leader-switch/remote-world.ts')).toMatch(/const pin = \{ WALNUT_DAEMON_DIR: dir, \.\.\.\(m === b \? place\.binPin \?\? \{\} : \{\}\) \}\n\s*await io\.op\('writeBin', bin, \{[^\n]*pin \}\)/)
    expect(read('scripts/leader-switch/real-world.ts')).toMatch(/binPin: \{ \.\.\.bMacEnv, [^\n]*WALNUT_REHEARSAL_PIDS: agentEnv\.WALNUT_REHEARSAL_PIDS/)
    expect(read('scripts/leader-switch/machine-ops.ts')).toMatch(/const program = walnutProgram\(process\.execPath, path\.join\(REPO, 'src', 'cli\.ts'\), o\.pin\)/)
    expect(read('scripts/leader-switch/machine-agent.ts')).toMatch(/setInterval\(\(\) => \{ try \{ recordDescendants\(\) \} catch \(err\) \{ console\.error\([^\n]*\} \}, \d+\)\.unref\(\)/)
  })
})
