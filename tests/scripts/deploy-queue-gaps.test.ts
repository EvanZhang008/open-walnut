/**
 * The deploy queue's wait for a busy Mac reaches past the first moment a build may begin, and the one
 * for tight memory past the gap itself
 * (scripts/lib/deploy-queue.sh DQ_BUSY_GAP, DQ_MEM_GAP). 2026-11-26 the gap went to 1200 s while
 * they stayed at 1200 and 600, so neither stretched anything until 11-30: a busy Mac restarted
 * production on the base gap like an idle one. Each default is read from the script itself.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import net from 'node:net'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

const SRC = fs.readFileSync(path.resolve(__dirname, '../../scripts/lib/deploy-queue.sh'), 'utf8')
function defaultOf(name: string, env: string): number {
  const m = SRC.match(new RegExp(`^${name}="\\$\\{${env}:-(\\d+)\\}"$`, 'm'))
  if (!m) throw new Error(`no default for ${name} (${env}) in deploy-queue.sh`)
  const fallback = SRC.match(new RegExp(`\\|\\| ${name}=(\\d+)$`, 'm'))
  expect(fallback?.[1], `${name}'s fallback matches its default`).toBe(m[1])
  return Number(m[1])
}

describe('deploy queue gaps', () => {
  it('a busy Mac holds the build past its first moment, tight memory past the gap itself, and the load wait stays short', () => {
    const gap = defaultOf('DQ_GAP', 'WALNUT_DEPLOY_MIN_GAP_SECS')
    const busy = defaultOf('DQ_BUSY_GAP', 'WALNUT_DEPLOY_BUSY_GAP_SECS')
    const mem = defaultOf('DQ_MEM_GAP', 'WALNUT_DEPLOY_MEM_GAP_SECS')
    // A build may begin DQ_PREBUILD before the gap's end. At or under that, a busy Mac would hold nothing;
    // over two minutes past it, the build misses the gap it could have used (2026-12-23: 166 minutes in two days).
    const first = gap - defaultOf('DQ_PREBUILD', 'WALNUT_DEPLOY_PREBUILD_SECS')
    expect(busy).toBeGreaterThan(first)
    expect(busy - first).toBeLessThanOrEqual(120)
    expect(mem).toBeGreaterThan(gap)
  })

  it('the build starts as late as the last builds allow, and a busy Mac still holds it 55 s more', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dq-fit-'))
    const LIB = path.resolve(__dirname, '../../scripts/lib/deploy-queue.sh')
    const sh = (body: string, env: Record<string, string> = {}) => {
      const r = spawnSync('bash', ['-c', `source "${LIB}"; set -euo pipefail; ${body}`], { encoding: 'utf8', env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: dir, WALNUT_DEPLOY_QUEUE_DIR: dir, ...env } })
      expect(r.stderr).toBe('')
      return r.stdout.trim()
    }
    const fit = (secs: number[] | null, env?: Record<string, string>) => {
      if (secs) fs.writeFileSync(path.join(dir, 'build-secs'), secs.map((n) => `${n}\n`).join(''))
      return sh('dq_prebuild_fit; echo "$DQ_PREBUILD $DQ_BUSY_GAP"', env)
    }
    try {
      expect(fit(null)).toBe('475 180')                      // nothing on record
      expect(fit([240, 250])).toBe('475 180')                // too few
      expect(fit([240, 278, 260])).toBe('378 277')           // the slowest and 100 s
      expect(fit([240, 278, 900, 250])).toBe('475 180')      // one slow build: as early as before
      expect(fit([60, 60, 60])).toBe('240 415')
      expect(fit([240, 278, 260], { WALNUT_DEPLOY_PREBUILD_SECS: '400' })).toBe('400 180')
      // How long a build took to be ready goes on record, the last five kept, also when no gap is left to wait for.
      fs.writeFileSync(path.join(dir, 'build-secs'), '1\n2\n3\n4\n5\n')
      sh('echo "abc $(( $(date +%s) - 300 )) /x/y.log" > "$WALNUT_DEPLOY_QUEUE_DIR/current"; dq_hold_gap')
      const kept = fs.readFileSync(path.join(dir, 'build-secs'), 'utf8').trim().split('\n').map(Number)
      expect(kept.slice(0, 4)).toEqual([2, 3, 4, 5])
      expect(kept).toHaveLength(5)
      expect(kept[4]).toBeGreaterThanOrEqual(300)
      expect(kept[4]).toBeLessThan(310)
      // A deploy run by hand, with no runner's record, writes nothing.
      fs.rmSync(path.join(dir, 'current')); sh('dq_hold_gap')
      expect(fs.readFileSync(path.join(dir, 'build-secs'), 'utf8').trim().split('\n')).toHaveLength(5)
    } finally { fs.rmSync(dir, { recursive: true, force: true }) }
  })

  it('a rest of the runner lasts what is left of the wait, a minute at most, and ends at once with a new request', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dq-rest-'))
    const LIB = path.resolve(__dirname, '../../scripts/lib/deploy-queue.sh')
    // sleep stands in: it moves the clock, and the second one files a request when `during` says so.
    const rest = (secs: number, during = ':', env: Record<string, string> = {}) => {
      const r = spawnSync('bash', ['-c', `source "${LIB}"; set -euo pipefail; q="$HOME"; n=0; sleep() { n=$((n + 1)); SECONDS=$((SECONDS + $1)); [[ $n != 2 ]] || { ${during}; }; }; dq_rest "$q" ${secs}; echo "$DQ_RESTED in $n"`], { encoding: 'utf8', env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: dir, WALNUT_DEPLOY_QUEUE_DIR: dir, ...env } })
      expect(r.stderr).toBe('')
      return r.stdout.trim()
    }
    try {
      fs.mkdirSync(path.join(dir, 'requests')); fs.writeFileSync(path.join(dir, 'requests', '1-a'), 'x\n')
      expect(rest(3000)).toBe('60 in 6')
      expect(rest(14)).toBe('14 in 2')
      expect(rest(3000, ':', { WALNUT_DEPLOY_REST_SECS: '20' })).toBe('20 in 2')
      expect(rest(3000, 'echo y > "$q/requests/2-b"')).toBe('20 in 2')
    } finally { fs.rmSync(dir, { recursive: true, force: true }) }
  })

  it('every hold of the runner that can outlast the busy stretch gives a busy Mac its window after it (2026-12-18: load 311)', () => {
    // 2026-12-18 the build waited for Walnut to be out of use until 19:01Z, its busy bound had run out at
    // 18:48Z meanwhile, and it built at a load of 100 on 14 cores; the load went to 311. Each sleep in
    // dq_runner either records held_at (when it releases the build, the busy hold counts again from
    // there) or says why it needs none. A new hold that does neither fails here.
    const body = SRC.match(/^dq_runner\(\) \{\n([\s\S]*?)\n\}\n/m)?.[1]
    expect(body, 'dq_runner in deploy-queue.sh').toBeTruthy()
    const lines = body!.split('\n')
    // A comment starts at a # after a space or at the line's start (never ${x#y} or ${#x}).
    const code = (l: string) => l.replace(/(^|\s)#.*$/, '')
    const sleeps = lines.map((l, i) => [l, i] as const).filter(([l]) => /(^|[;\s(])(sleep|dq_rest)\s/.test(code(l)))
    expect(sleeps.length).toBeGreaterThanOrEqual(8)
    // Its own marker, in the two lines before it or on its line (a rest says how long it was, so its marker
    // follows it): held_at set to its end, or why none (a reason of a few words).
    const marked = (i: number) => lines.slice(Math.max(0, i - 2), i + (lines[i].includes('dq_rest') ? 4 : 1)).some((l) => /^\s*held_at=\$\(\(|# no held_at: \S+ \S+ \S+/.test(l))
    const bare = sleeps.filter(([, i]) => !marked(i))
    expect(bare.map(([l]) => l.trim()), 'a hold in dq_runner that neither sets held_at nor says "# no held_at: <why>"').toEqual([])
    // A build thrown away because Walnut came into use is a hold too: the next one waits for a busy Mac.
    expect(body).toMatch(/Walnut came into use while [^\n]*\n(\s*#[^\n]*\n)*\s*held_at=\$\(date \+%s\)\n\s*continue/)
    // And held_at moves the busy bounds.
    expect(SRC).toMatch(/\(\( held_at \+ DQ_WAKE_BUSY > bend \)\) && bend=\$\(\( held_at \+ DQ_WAKE_BUSY \)\)/)
    expect(SRC).toMatch(/\(\( held_at \+ wmem > mend \)\) && mend=\$\(\( held_at \+ wmem \)\)/)
  })

  it('the gap counts from the last planned server start too: an app update restarts with no deploy', () => {
    // 2026-12-04 06:27Z a deploy restarted production, 06:33Z the Mac app's update restarted it again
    // (no deploy), and the next deploy went at 06:48Z, 15.1 minutes after it: last-restart knew only deploys.
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dq-planned-'))
    try {
      fs.mkdirSync(path.join(home, 'local'))
      const read = () => spawnSync('bash', ['-c', `source "${path.resolve(__dirname, '../../scripts/lib/deploy-queue.sh')}"; dq_last_planned_stop`],
        { encoding: 'utf8', env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: home, WALNUT_DEPLOY_DATA_DIR_TEST: home } }).stdout.trim()
      expect(read()).toBe('0')
      fs.writeFileSync(path.join(home, 'local', 'last-planned-stop.json'), JSON.stringify({ reason: 'app-update', pid: 0, takenAt: 1796366023412 }))
      expect(read()).toBe('1796366023')
      fs.writeFileSync(path.join(home, 'local', 'last-planned-stop.json'), '{"reason":"deploy","takenAt":"soon"}')
      expect(read()).toBe('0')
      // A deploy already waiting for its stop time: a planned stop after that time was written moves it later.
      fs.writeFileSync(path.join(home, 'local', 'last-planned-stop.json'), JSON.stringify({ reason: 'app-update', pid: 0, takenAt: 1_796_366_000_000 }))
      const stopAt = (at: number, now: number) => spawnSync('bash', ['-c', `source "${path.resolve(__dirname, '../../scripts/lib/deploy-queue.sh')}"; dq_planned_stop_at ${at} ${now}`],
        { encoding: 'utf8', env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: home, WALNUT_DEPLOY_DATA_DIR_TEST: home } }).stdout.trim()
      const gap = defaultOf('DQ_GAP', 'WALNUT_DEPLOY_MIN_GAP_SECS')
      expect(stopAt(1_796_365_900, 1_796_366_100)).toBe(String(1_796_366_000 + gap))
      // One the stop time already covers, or one still to come, changes nothing.
      expect(stopAt(1_796_366_000 + gap + 60, 1_796_366_100)).toBe(String(1_796_366_000 + gap + 60))
      expect(stopAt(1_796_365_900, 1_796_365_950)).toBe('1796365900')
    } finally {
      fs.rmSync(home, { recursive: true, force: true })
    }
    // The runner's gap reads it beside last-restart, and never a time still to come.
    expect(SRC).toMatch(/last="\$\(dq_num "\$q\/last-restart"\)"\n\s+at="\$\(dq_last_start "\$\(date \+%s\)"\)"; \(\( at > last \)\) && last=\$at/)
    // And the wait before the stop reads it again each poll.
    const hold = SRC.slice(SRC.indexOf('dq_hold_gap() {'), SRC.indexOf('\n}\n', SRC.indexOf('dq_hold_gap() {')))
    expect(hold.match(/dq_planned_stop_at "\$at" "\$now"/g)).toHaveLength(2)
  })

  it('the gap counts from the running server\'s own start: a crash the launcher restarts writes no record', async () => {
    // 2026-12-05: SIGBUS crashes at 00:33Z and 05:09Z, and a deploy restarted production again 2.5 and
    // 3.5 minutes later: the gap counted only from deploys (last-restart) and planned stops.
    if (spawnSync('sh', ['-c', 'command -v lsof']).status !== 0) return
    const LIB = path.resolve(__dirname, '../../scripts/lib/deploy-queue.sh')
    const q = fs.mkdtempSync(path.join(os.tmpdir(), 'dq-start-'))
    const server = net.createServer()
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const port = (server.address() as net.AddressInfo).port
    // The listener is this test's own process. Its start as the OS records it, read another way than
    // the age the queue reads (process.uptime() starts when the runtime is up, seconds after the exec
    // on a loaded runner): ps's own start stamp.
    const lstart = Date.parse(spawnSync('ps', ['-o', 'lstart=', '-p', String(process.pid)], { encoding: 'utf8' }).stdout.trim())
    if (!Number.isFinite(lstart)) return
    const ownStart = Math.floor(lstart / 1000)
    const call = (fn: string, extra: Record<string, string> = {}) => spawnSync('bash', ['-c', `source "${LIB}"; ${fn}`], {
      encoding: 'utf8', env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: q, WALNUT_DEPLOY_QUEUE_DIR: q, ...extra },
    }).stdout.trim()
    try {
      expect(call('dq_server_started'), 'a test queue names its port or reads none').toBe('0')
      const started = Number(call('dq_server_started', { WALNUT_DEPLOY_PORT_TEST: String(port) }))
      expect(Math.abs(started - ownStart), 'the listener\'s own start, from its age').toBeLessThanOrEqual(2)
      // The listener here started at `started`; a gap long enough that it is still inside it.
      const env = { WALNUT_DEPLOY_PORT_TEST: String(port), WALNUT_DEPLOY_MIN_GAP_SECS: String(Math.floor(Date.now() / 1000) - started + 600) }
      // ps reports an age in whole seconds, so two reads may differ by one, and a process under a second
      // old can read as started a second from now, which is not counted: the time asked for is past that.
      const now = Math.floor(Date.now() / 1000) + 2
      const near = (got: string, want: number) => expect(Math.abs(Number(got) - want)).toBeLessThanOrEqual(1)
      near(call(`dq_last_start ${now}`, env), started)
      // A stop time written before that start moves to a whole gap after it.
      const gap = Number(env.WALNUT_DEPLOY_MIN_GAP_SECS)
      near(call(`dq_planned_stop_at ${started - 10} ${now}`, env), started + gap)
      // A start "after now" (a clock the caller passed earlier) is not counted, and hides no planned stop.
      expect(Number(call(`dq_last_start ${started - 5}`, env))).toBe(0)
      // A server that keeps restarting holds deploys for one gap at most from when it first did.
      fs.writeFileSync(path.join(q, 'start-hold-since'), String(now - gap))
      expect(Number(call(`dq_last_start ${now}`, env)), 'past its one gap, a crash start holds nothing').toBe(0)
      // Once that start is outside the gap, the hold mark goes.
      call(`dq_last_start ${started + gap + 1}`, env)
      expect(fs.existsSync(path.join(q, 'start-hold-since'))).toBe(false)
    } finally {
      server.close()
      fs.rmSync(q, { recursive: true, force: true })
    }
  })
})
