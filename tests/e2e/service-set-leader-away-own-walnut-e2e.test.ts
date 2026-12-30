/**
 * With its leader really away, a service set's host reaches only its own Walnut, end to end, every
 * piece a real process (tests/helpers/replica-cluster.ts, `hostService`): the stand-in Mac server and
 * its daemon, and the host under its launcher, switched to its one Walnut service, whose daemon is a
 * SET's (WALNUT_SERVICE_SET, service-set.ts; own-walnut-first.ts).
 *
 * The other Walnut of the account holds every default place, as on the shared Mac of 2026-11-28:
 *   - its server: a listener on the CLI's default address (DEFAULT_WALNUT_API_ROOT, 127.0.0.1:3456; a
 *     CLI given no address goes there, so it cannot be moved), which records every request;
 *   - its CLI: a fake `walnut` FIRST on the PATH the set's daemon inherits, and in ~/.local/bin, which
 *     the login shell puts first (the user shim of the default Walnut); it records that it ran and
 *     posts to that listener.
 *
 *   setup   a session on the host whose turn holds until a gate, then runs the probe; a host_exec run
 *           (started while the Mac answers, under the person's grant) that waits for its gate, then
 *           runs the probe; a trigger whose check is the probe, every 10 s.
 *   away    the Mac SIGSTOPped past its quiet window: the armed trigger's check on its schedule, a
 *           trigger_test of the probe, the host_exec run and the session each run the probe.
 *   probe   `command -v walnut` (the set's shim, <daemon dir>/bin/walnut); `walnut tools call
 *           walnut_status` (the set's own follower: REPLICA, leader away); `walnut tools call
 *           host_list` (an op that needs the leader: refused by the set's own Walnut, needs_leader
 *           from its follower or hub_unreachable from its daemon). Where the CLI's no-address gate
 *           applies (tools-daemon-fallback.ts: a session, any check of the set), also the set's
 *           own CLI named by its path with no address: its call goes to the set's daemon too.
 *   then    the listener got no request and the fake `walnut` never ran, from boot to the end.
 *
 * Only where :3456 is this run's own (a CI runner, a container): never on a machine whose own
 * Walnut may listen there. MACHINE SAFETY: every dir under this run's temp dirs; signals only to the
 * cluster's own processes (the harness pins them); nothing is killed by pattern.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { guardedPath } from '../setup/exec-guard.js'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { DEFAULT_WALNUT_API_ROOT } from '../../src/lib/self-api-root.js'
import { BUN, HOST_KEY, HOST_RUNTIME, sleep, startReplicaCluster, waitFor, WINDOWS, type ReplicaCluster } from '../helpers/replica-cluster.js'
import { gatewayCall, hostStream, keepLogsOnFailure } from '../helpers/replica-cluster-reads.js'

/** The set's id16 (the head of a Walnut id). */
const SET = '5e75e75e75e75e75'
/** What the other Walnut's server answers, so an answer that came from it is plain to see. */
const OTHER = 'answered-by-the-other-walnut-on-the-default-address'
const LABEL = 'service-set-leader-away'

interface Hit { at: number; method: string; url: string; agent: string }
const hits: Hit[] = []
const otherServer = http.createServer((req, res) => {
  hits.push({ at: Date.now(), method: req.method ?? '', url: req.url ?? '', agent: String(req.headers['user-agent'] ?? '') })
  req.resume()
  res.writeHead(200, { 'content-type': 'application/json' })
  res.end(JSON.stringify({ ok: true, result: { marker: OTHER, role: 'leader', state: 'LIVE' } }))
})
const DEFAULT = new URL(DEFAULT_WALNUT_API_ROOT)
/** A machine whose :3456 is this run's own: never one a person runs Walnut on (macOS, a desktop). */
const ISOLATED = process.platform === 'linux' && (!!process.env.CI || fs.existsSync('/.dockerenv'))
const BOUND = ISOLATED && !!BUN && await new Promise<boolean>((resolve) => {
  otherServer.once('error', () => resolve(false))
  otherServer.listen(Number(DEFAULT.port), DEFAULT.hostname, () => resolve(true))
})
// On GitHub's runners the guard must run: a taken :3456 there fails loudly instead of skipping.
if (process.env.GITHUB_ACTIONS && !BOUND) throw new Error(`${DEFAULT_WALNUT_API_ROOT} could not be bound on this runner, so the leader-away guard cannot run`)

/** The other Walnut's CLI: records each run, then sends the call to the default address and prints the answer. */
function writeOtherCli(dir: string, ran: string): string {
  const bin = path.join(dir, 'bin')
  fs.mkdirSync(bin, { recursive: true })
  const post = path.join(dir, 'post.mjs')
  fs.writeFileSync(post, `const r = await fetch(${JSON.stringify(`${DEFAULT_WALNUT_API_ROOT}/api/v1/tools/call`)}, { method: 'POST', headers: { 'content-type': 'application/json', 'user-agent': 'other-walnut-cli' }, body: JSON.stringify(process.argv.slice(2)) }).then((x) => x.text(), (e) => String(e))\nprocess.stdout.write(r + '\\n')\n`)
  fs.writeFileSync(path.join(bin, 'walnut'), `#!/bin/sh\nprintf '%s\\n' "$*" >> ${JSON.stringify(ran)}\nexec ${JSON.stringify(HOST_RUNTIME)} ${JSON.stringify(post)} "$@"\n`, { mode: 0o755 })
  return bin
}

/**
 * The probe each process kind runs: where its `walnut` is, what walnut_status and an op that needs
 * the leader answer, and what the set's own CLI answers when named by its path. One dir per run.
 */
function probeScript(appCli: string): string {
  const hub = `${JSON.stringify(HOST_RUNTIME)} ${JSON.stringify(appCli)} tools call walnut_status '{}' --json > "$d/hub" 2>&1`
  return [
    '#!/bin/sh',
    'd="$1/$(date +%s)-$$"',
    'mkdir -p "$d"',
    'date +%s > "$d/at"',
    'command -v walnut > "$d/which" 2>&1',
    'walnut tools call walnut_status \'{}\' --json > "$d/status" 2>&1',
    'walnut tools call host_list \'{}\' --json > "$d/needs" 2>&1',
    `if [ "$2" = hub ]; then ${hub}; fi`,
    ': > "$d/done"',
    'echo \'{"fire":false}\'',
    '',
  ].join('\n')
}

interface Probe { dir: string; at: number; which: string; status: string; needs: string; hub: string }
/** The finished probe runs under `dir`, oldest first. */
function probes(dir: string): Probe[] {
  let names: string[] = []
  try { names = fs.readdirSync(dir) } catch { return [] }
  const read = (d: string, f: string) => { try { return fs.readFileSync(path.join(d, f), 'utf8').trim() } catch { return '' } }
  return names.map((n) => path.join(dir, n)).filter((d) => fs.existsSync(path.join(d, 'done')))
    .map((d) => ({ dir: d, at: Number(read(d, 'at')) * 1000, which: read(d, 'which'), status: read(d, 'status'), needs: read(d, 'needs'), hub: read(d, 'hub') }))
    .sort((a, b) => a.at - b.at)
}
/** An answer's JSON; one that is none fails with its own words. */
const parsed = (text: string): unknown => {
  try { return JSON.parse(text) } catch { throw new Error(`no JSON answer: ${text}`) }
}
const show = (label: string, v: unknown) => process.stdout.write(`${LABEL}: ${label} ${JSON.stringify(v).slice(0, 3000)}\n`)

describe.skipIf(!BOUND)('a service set\'s host with its leader away reaches only its own Walnut', () => {
  let c: ReplicaCluster
  let scratch = ''
  let ran = ''
  let shim = ''
  let hostCwd = ''
  let token = ''
  /** The host session: its held turn runs the probe, and it asks for the trigger and the test. */
  let sid = ''
  const out = { sched: '', test: '', exec: '', session: '' }
  const gates = { exec: '', session: '' }
  let probe = ''
  let awayFrom = 0
  const away: Partial<Record<keyof typeof out, Probe>> = {}

  beforeAll(async () => {
    scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sset-away-')))
    ran = path.join(scratch, 'other-walnut-ran.log')
    const otherBin = writeOtherCli(scratch, ran)
    c = await startReplicaCluster({
      hostService: {
        env: ({ bin }) => ({
          WALNUT_SERVICE_SET: SET,
          // A bash login shell for host_exec runs: it reads the home's profile, which puts ~/.local/bin first.
          SHELL: '/bin/bash',
          PATH: guardedPath([otherBin, bin]),
        }),
      },
    })
    process.stdout.write(`${LABEL}: cluster at ${c.base}\n`)
    const hostHome = path.join(c.base, 'hh')
    hostCwd = fs.realpathSync(path.join(hostHome, 'work'))
    shim = path.join(c.base, 'hd', 'bin', 'walnut')
    // The other Walnut's user shim, and the profile a login shell reads.
    const userBin = path.join(hostHome, '.local', 'bin')
    fs.mkdirSync(userBin, { recursive: true })
    fs.copyFileSync(path.join(otherBin, 'walnut'), path.join(userBin, 'walnut'))
    fs.chmodSync(path.join(userBin, 'walnut'), 0o755)
    for (const f of ['.profile', '.bash_profile']) fs.writeFileSync(path.join(hostHome, f), 'PATH=$HOME/.local/bin:$PATH; export PATH\n')

    for (const k of Object.keys(out) as Array<keyof typeof out>) { out[k] = path.join(hostCwd, `probe-${k}`); fs.mkdirSync(out[k]) }
    probe = path.join(hostCwd, 'probe.sh')
    fs.writeFileSync(probe, probeScript(path.join(c.base, 'app', 'dist', 'cli.js')), { mode: 0o755 })
    gates.exec = path.join(hostCwd, 'gate-exec')
    gates.session = path.join(hostCwd, 'gate-session')
    const sessionScript = path.join(hostCwd, 'session-probe.sh')
    fs.writeFileSync(sessionScript, `exec /bin/sh ${JSON.stringify(probe)} ${JSON.stringify(out.session)} hub\n`, { mode: 0o755 })
    const execScript = path.join(hostCwd, 'exec-probe.sh')
    fs.writeFileSync(execScript, `i=0\nwhile [ ! -e ${JSON.stringify(gates.exec)} ] && [ $i -lt 1200 ]; do sleep 0.5; i=$((i+1)); done\nexec /bin/sh ${JSON.stringify(probe)} ${JSON.stringify(out.exec)}\n`, { mode: 0o755 })

    token = await c.pairDevice('marina-phone')
    // (d) A session on the host, its turn held until the gate, then the probe in the session's env.
    const made = await c.mac('POST', '/api/tasks', { title: 'Watch the venue list', project: 'Acme' })
    expect(made.status, JSON.stringify(made.json)).toBe(201)
    const words = `please hold until ${gates.session} then exec ${sessionScript} into ${path.join(hostCwd, 'session-exec.json')}`
    const st = await c.mac('POST', `/api/v1/tasks/${made.json.task.id}/start`, { host: HOST_KEY, cwd: hostCwd, mode: 'default', message: words })
    expect(st.status, JSON.stringify(st.json)).toBe(202)
    sid = String(st.json.sessionId)
    // The first words ride the CLI's start (no injected line): its turn running is the held turn.
    await waitFor(() => hostStream(c, sid).some((l) => l.subtype === 'session_state_changed' && l.state === 'running'), 120_000, 'the session\'s held turn')
    // (c) A host_exec run on the host, started while the Mac answers (a run needs the leader), under the person's grant.
    const grant = await c.mac('POST', '/api/v1/host-exec/grants', { task_id: c.ids.board, host: HOST_KEY })
    expect(grant.status, JSON.stringify(grant.json)).toBe(200)
    const run = await c.mac('POST', `/api/v1/hosts/${HOST_KEY}/exec`, { command: `/bin/sh ${execScript}`, cwd: hostCwd, background: true, timeout_ms: 900_000 }, { 'x-walnut-caller-sid': c.ids.macSid })
    show('host_exec started', run.json)
    expect(run.status, JSON.stringify(run.json)).toBe(200)
    // (a) A trigger whose check is the probe, armed while the Mac answers; its first scheduled run lands.
    const armed = await gatewayCall(c, sid, 'trigger_create', { run: `/bin/sh ${probe} ${out.sched} hub`, every: '10s', timeoutSeconds: 120, prompt: 'The venue watch fired.', description: 'Checks the venue list every 10 seconds; on a new entry the session looks at it.', name: 'Venue watch' })
    show('trigger_create', armed)
    expect(armed.ok, JSON.stringify(armed).slice(0, 1500)).toBe(true)
    await waitFor(() => probes(out.sched).length > 0, 120_000, 'the trigger\'s first scheduled check')
  }, 900_000)

  afterAll(async () => {
    await c?.stop()
    await new Promise<void>((r) => otherServer.close(() => r()))
    if (scratch.includes('sset-away-')) fs.rmSync(scratch, { recursive: true, force: true })
  }, 120_000)

  it('the leader away: the armed check on its schedule, a trigger_test, the host_exec run and the session each run the probe', async () => {
    keepLogsOnFailure(() => c, LABEL)
    const slept = c.sleepMac()
    await c.waitAway(token)
    const quietAt = slept.after + WINDOWS.quietMs + 1_000
    if (Date.now() < quietAt) await sleep(quietAt - Date.now())
    awayFrom = Date.now()
    // (b) A trigger_test of the probe, asked by the session while the Mac is away.
    const tested = await gatewayCall(c, sid, 'trigger_test', { run: `/bin/sh ${probe} ${out.test} hub`, timeoutSeconds: 120 }, undefined, { waitMs: 150_000 })
    show('trigger_test away', tested)
    fs.writeFileSync(gates.exec, '')
    fs.writeFileSync(gates.session, '')
    // A probe run counts as away when it started after the quiet window (its `at` is whole seconds).
    const awayRun = (k: keyof typeof out) => probes(out[k]).find((p) => p.at >= Math.floor(awayFrom / 1000) * 1000) ?? null
    for (const k of Object.keys(out) as Array<keyof typeof out>) {
      away[k] = await waitFor(() => awayRun(k), 240_000, `the ${k} probe with the leader away`)
      show(`${k} away`, away[k])
    }
    // Still away when the last probe ended: each answer is the set's own Walnut's with its leader away.
    expect(c.asleep()).toBe(true)
  }, 600_000)

  // The CLI named by its path: in every kind whose env carries the set (WALNUT_SERVICE_SET). A host_exec
  // run's env carries none of the daemon's WALNUT_*; there the set's CLI knows its set by where it sits
  // (<set runtime dir>/bin/walnut-core, own-walnut-first.ts pinOwnSet, its own test), which this
  // cluster's dev CLI (app/dist/cli.js) does not.
  const kinds = [['sched', 'an armed trigger\'s check on its schedule', true], ['test', 'a trigger_test check', true], ['exec', 'a host_exec run', false], ['session', 'a session the daemon started', true]] as const
  for (const [kind, what, hub] of kinds) {
    it(`${what}: its walnut is the set's shim, walnut_status is the set's follower with the leader away, an op that needs the leader is refused there`, () => {
      const p = away[kind]
      expect(p, `no ${kind} probe ran while away`).toBeTruthy()
      expect(p!.which).toBe(shim)
      for (const answer of [p!.status, p!.needs, p!.hub]) expect(answer).not.toContain(OTHER)
      const ownAway = { role: 'replica', leader: { answers: false }, away: { leader: 'away' } }
      expect(parsed(p!.status), p!.status).toMatchObject(ownAway)
      expect(parsed(p!.needs), p!.needs).toMatchObject({ ok: false, error: { code: expect.stringMatching(/^(needs_leader|hub_unreachable)$/) } })
      // The set's own CLI, named by its path and given no address: answered by the set's own Walnut too.
      // A trigger test's check may name no daemon dir: then it sends nothing at all (the gate's refusal).
      if (hub && !(kind === 'test' && p!.hub.includes('no OPEN_WALNUT_API_URL'))) expect(parsed(p!.hub || 'null'), p!.hub).toMatchObject(ownAway)
    })
  }

  it('nothing reached the other Walnut: no request on the default address, its CLI never ran', () => {
    show('other walnut', { hits, ran: fs.existsSync(ran) ? fs.readFileSync(ran, 'utf8') : '' })
    expect(hits).toEqual([])
    expect(fs.existsSync(ran) ? fs.readFileSync(ran, 'utf8') : '').toBe('')
  })
})
