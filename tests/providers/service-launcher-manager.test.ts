/**
 * `walnut daemon install|update` with the launcher (DaemonServiceDeps.launcher, the experiment
 * service_launcher): the systemd/launchd manager and the cron manager write the launcher script and a
 * config that runs it, ask the launcher for the switch and wait for its answer; a plain config becomes
 * the launcher's with the old daemon as its first version; with the experiment off a launcher's config
 * becomes the plain one again; and an older Walnut can still read and rewrite what this one wrote.
 */
import { describe, expect, it, vi } from 'vitest'
import {
  createDaemonServiceManager, daemonServiceConfigPath, type DaemonServiceCommandResult, type DaemonServiceDeps,
} from '../../src/providers/daemon-service-manager.js'
import { createCronDaemonServiceManager, type CronServiceDeps } from '../../src/providers/daemon-service-cron.js'
import {
  hasLauncherShape, readDaemonServiceExecutable, renderDaemonLaunchAgent, renderDaemonSystemdUnit, replaceDaemonServiceExecutable, type DaemonServiceConfig,
} from '../../src/providers/daemon-service-config.js'
import {
  cronLineState, crontabWithDaemonLine, daemonCronLine, daemonCronMinuteLine, readDaemonBootExecutable, renderDaemonBootScript,
} from '../../src/providers/daemon-service-boot-script.js'
import { launcherRollbackWords, launcherSeed, switchPutBack, type LauncherControl, type LauncherResult } from '../../src/providers/service-launcher-control.js'
import { isLauncherScript, renderLauncherScript } from '../../src/providers/service-launcher-script.js'

const HOME = '/home/walnut'
const ROOT = `${HOME}/.local/share/open-walnut/daemon`
const OLD = `${ROOT}/versions/${'a'.repeat(64)}/daemon`
const NEW = `${ROOT}/versions/${'b'.repeat(64)}/daemon`
const UNIT = daemonServiceConfigPath('linux', HOME, 'user')
const SCRIPT = `${ROOT}/walnut-launcher.sh`
const BOOT = `${ROOT}/daemon-boot.sh`

const config = (executable: string, platform: 'linux' | 'darwin' = 'linux'): DaemonServiceConfig => ({
  platform, home: HOME, executable, args: ['--service'], runtimeDir: '/tmp/open-walnut', stateDir: ROOT, path: '/usr/bin:/bin',
})

/** A launcher double: records what it was asked, and answers a switch with `answer`. */
function fakeLauncher(script: string, backend: 'systemd' | 'cron', o: { answer?: LauncherResult['outcome']; refuses?: string; current?: string; handoverAnswer?: Pick<LauncherResult, 'outcome' | 'reason'> } = {}) {
  const asked: string[] = []
  const files = new Map<string, string>()
  let byHandover = false
  const control: LauncherControl = {
    script,
    render: (c, seed) => renderLauncherScript({ ...c, executable: seed }, { backend, self: script }),
    seed: async () => launcherSeed(files.get(script) ?? ''),
    facts: async () => (o.current ? { current: o.current, good: o.current, phase: 'committed', since: 1 } : null),
    request: async (exe, prepared) => { asked.push(`request ${exe} prepared=${prepared}`); return 'id1' },
    prepared: async (id, how) => { byHandover = how?.handover === true; asked.push(`prepared ${id}${byHandover ? ' handover' : ''}`) },
    withdraw: async (id) => { asked.push(`withdraw ${id}`) },
    wait: async (id) => { asked.push(`wait ${id}`); return byHandover && o.handoverAnswer ? { id, exe: NEW, ...o.handoverAnswer } : { id, outcome: o.answer ?? 'committed', exe: NEW, reason: o.answer === 'rolledback' ? 'the new version was not ready within 90 s' : '' } },
    chmod: async () => { asked.push('chmod') },
    refuses: async () => o.refuses ?? null,
    rollback: async (exe) => { asked.push(`rollback ${exe}`); return { id: 'b1', outcome: 'rolledback', exe, reason: '' } },
    reset: async () => { asked.push('reset') },
  }
  return { control, asked, files }
}

/** What the running service answers each ask of an update that may hand over; the asks are noted. */
interface HandoverAsks { answers: Array<'handover' | 'prepared' | Error> }
const asksOf = (events: string[], h: HandoverAsks | undefined): Pick<DaemonServiceDeps, 'prepareUpdate' | 'handsOver'> => h ? {
  handsOver: () => true,
  prepareUpdate: async (o) => {
    events.push(o?.handover ? 'ask handover' : 'ask plain')
    const a = h.answers.shift()
    if (a instanceof Error) throw a
    return a
  },
} : { prepareUpdate: async () => { events.push('prepareUpdate') } }

function systemdHarness(o: { unit: string | null; launcher?: ReturnType<typeof fakeLauncher>; prepared?: string; handover?: HandoverAsks }) {
  const files = o.launcher?.files ?? new Map<string, string>()
  if (o.unit !== null) files.set(UNIT, o.unit)
  const commands: string[] = []
  const run = async (program: string, args: string[]): Promise<DaemonServiceCommandResult> => {
    const line = [program, ...args].join(' ')
    commands.push(line)
    if (line.includes('is-active')) return { code: files.has(UNIT) ? 0 : 3, stdout: files.has(UNIT) ? 'active\n' : 'inactive\n', stderr: '' }
    if (line.includes('is-enabled')) return { code: files.has(UNIT) ? 0 : 1, stdout: files.has(UNIT) ? 'enabled\n' : 'disabled\n', stderr: '' }
    if (line.includes(' show ')) return { code: 0, stdout: `FragmentPath=${files.has(UNIT) ? UNIT : ''}\nDropInPaths=\n`, stderr: '' }
    if (line.startsWith('loginctl')) return { code: 0, stdout: 'Linger=yes\n', stderr: '' }
    return { code: 0, stdout: '', stderr: '' }
  }
  const events: string[] = []
  const deps: DaemonServiceDeps = {
    platform: 'linux', home: HOME, uid: 1000, user: 'walnut', path: '/usr/bin:/bin', stateDir: ROOT, runtimeDir: '/tmp/open-walnut', run,
    writeConfig: async (file, text) => { events.push(`write ${file}`); files.set(file, text) },
    removeConfig: async (file) => { files.delete(file) },
    readConfig: async (file) => files.get(file) ?? null,
    inspectConfig: async (file) => ({ present: files.has(file), owned: files.has(file) }),
    prepareExecutable: async () => ({ executable: o.prepared ?? NEW, args: ['--service'] }),
    ready: async (_s, exe) => { events.push(`ready ${exe}`); return true },
    stay: async () => null,
    ...asksOf(events, o.handover),
    proveBoot: async () => null,
    ...(o.launcher ? { launcher: o.launcher.control } : {}),
    sleep: async () => {},
  }
  return { manager: createDaemonServiceManager(deps), files, commands, events }
}

describe('the systemd manager with the launcher', () => {
  it('turns a plain unit into the launcher\'s, with the running daemon as its first version, and asks for the switch', async () => {
    const L = fakeLauncher(SCRIPT, 'systemd')
    const h = systemdHarness({ unit: renderDaemonSystemdUnit(config(OLD), 'user'), launcher: L })
    const result = await h.manager.update({ scope: 'user' })
    expect(result.ok).toBe(true)
    const unit = h.files.get(UNIT)!
    expect(unit).toContain(`ExecStart="${SCRIPT}" "--service"`)
    expect(unit).toContain('Restart=always')
    expect(unit).toContain('StartLimitIntervalSec=0')
    expect(launcherSeed(h.files.get(SCRIPT)!)).toBe(OLD)
    // The request waits for the old daemon's prepare, the unit restarts into the launcher, then its answer.
    expect(L.asked).toEqual(['reset', `request ${NEW} prepared=false`, 'chmod', 'prepared id1', 'wait id1'])
    expect(h.events.indexOf('prepareUpdate')).toBeLessThan(h.events.indexOf(`ready ${NEW}`))
    expect(h.commands).toContain('systemctl --user daemon-reload')
    expect(h.commands).toContain('systemctl --user restart open-walnut-daemon.service')
  })

  it('a launcher already running takes the switch itself: the unit is neither rewritten nor restarted', async () => {
    const L = fakeLauncher(SCRIPT, 'systemd', { current: OLD })
    const unit = renderDaemonSystemdUnit(config(OLD), 'user', { launcher: SCRIPT })
    L.files.set(SCRIPT, renderLauncherScript(config(OLD), { backend: 'systemd', self: SCRIPT }))
    const h = systemdHarness({ unit, launcher: L })
    const result = await h.manager.update({ scope: 'user' })
    expect(result.ok).toBe(true)
    expect(h.files.get(UNIT)).toBe(unit)
    expect(h.commands.some((c) => c.includes('restart') || c.includes('daemon-reload'))).toBe(false)
    // The seed stays the launcher's: only the launcher writes which version runs.
    expect(launcherSeed(h.files.get(SCRIPT)!)).toBe(OLD)
    expect(L.asked).toContain(`request ${NEW} prepared=false`)
    expect(L.asked).not.toContain('reset')
  })

  it('a switch the launcher put back is the build\'s failure (the server holds it a day)', async () => {
    const L = fakeLauncher(SCRIPT, 'systemd', { current: OLD, answer: 'rolledback' })
    L.files.set(SCRIPT, renderLauncherScript(config(OLD), { backend: 'systemd', self: SCRIPT }))
    const h = systemdHarness({ unit: renderDaemonSystemdUnit(config(OLD), 'user', { launcher: SCRIPT }), launcher: L })
    const result = await h.manager.update({ scope: 'user' })
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.failure.code).toBe('launcherRolledBack')
    expect(result.failure.stopped).toBe(true)
    expect(result.failure.message).toMatch(/not ready within 90 s/)
  })

  it('drill D3: the rollback words name the version the launcher put back (its state after), not the one current before the switch', async () => {
    const PROVEN = `${ROOT}/versions/${'c'.repeat(64)}/daemon`
    const L = fakeLauncher(SCRIPT, 'systemd', { current: OLD, answer: 'rolledback' })
    // OLD was current but still in its probation; the launcher went back to its good version, PROVEN.
    let reads = 0
    L.control.facts = async () => ({ current: reads++ === 0 ? OLD : PROVEN, good: PROVEN, phase: 'committed', since: 1 })
    L.files.set(SCRIPT, renderLauncherScript(config(OLD), { backend: 'systemd', self: SCRIPT }))
    const h = systemdHarness({ unit: renderDaemonSystemdUnit(config(OLD), 'user', { launcher: SCRIPT }), launcher: L })
    const result = await h.manager.update({ scope: 'user' })
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.failure.rollback).toBe(`the launcher put ${PROVEN} back`)
    // The put-back after a version that answered and then did not stay reads the launcher the same way.
    expect(await launcherRollbackWords({ facts: async () => ({ current: PROVEN, good: PROVEN, phase: 'committed', since: 1 }), rollback: async (exe) => ({ id: 'b', outcome: 'rolledback', exe, reason: '' }) }, NEW, 'gone', OLD))
      .toBe(`the launcher put ${PROVEN} back`)
    expect(await switchPutBack({ facts: async () => null }, { id: 'x', outcome: 'rolledback', exe: NEW, reason: '' }, OLD)).toBe(OLD)
  })

  it('a version the launcher refuses today changes nothing and stops no daemon', async () => {
    const L = fakeLauncher(SCRIPT, 'systemd', { current: OLD, refuses: 'this version failed here 3 minutes ago' })
    const h = systemdHarness({ unit: renderDaemonSystemdUnit(config(OLD), 'user', { launcher: SCRIPT }), launcher: L })
    const result = await h.manager.update({ scope: 'user' })
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.failure.code).toBe('launcherRefused')
    expect(h.events).not.toContain('prepareUpdate')
    expect(h.events.some((e) => e.startsWith('write'))).toBe(false)
  })

  it('with the experiment off, a launcher\'s unit becomes the plain unit again', async () => {
    const h = systemdHarness({ unit: renderDaemonSystemdUnit(config(OLD), 'user', { launcher: SCRIPT }) })
    const result = await h.manager.update({ scope: 'user' })
    expect(result.ok).toBe(true)
    expect(h.files.get(UNIT)).toBe(renderDaemonSystemdUnit(config(NEW), 'user'))
  })

  it('a launcher unit an older Walnut put its daemon in (its restart policy kept) becomes the plain unit, whole', async () => {
    const oldWalnuts = replaceDaemonServiceExecutable('linux', renderDaemonSystemdUnit(config(OLD), 'user', { launcher: SCRIPT }), OLD)
    expect(hasLauncherShape('linux', oldWalnuts)).toBe(true)
    expect(hasLauncherShape('linux', renderDaemonSystemdUnit(config(OLD), 'user'))).toBe(false)
    const h = systemdHarness({ unit: oldWalnuts })
    expect((await h.manager.update({ scope: 'user' })).ok).toBe(true)
    expect(h.files.get(UNIT)).toBe(renderDaemonSystemdUnit(config(NEW), 'user'))
  })
})

describe('what an older Walnut reads in the launcher\'s configs', () => {
  it('reads the launcher unit and plist like its own, and its update puts its daemon in the launcher\'s place', () => {
    const unit = renderDaemonSystemdUnit(config(OLD), 'user', { launcher: SCRIPT })
    expect(readDaemonServiceExecutable('linux', unit)).toBe(SCRIPT)
    const rewritten = replaceDaemonServiceExecutable('linux', unit, OLD)
    expect(readDaemonServiceExecutable('linux', rewritten)).toBe(OLD)
    const plist = renderDaemonLaunchAgent(config(OLD, 'darwin'), { launcher: SCRIPT })
    expect(plist).toContain('<key>KeepAlive</key>\n\t<true/>')
    expect(readDaemonServiceExecutable('darwin', plist)).toBe(SCRIPT)
    expect(hasLauncherShape('darwin', replaceDaemonServiceExecutable('darwin', plist, OLD))).toBe(true)
    expect(hasLauncherShape('darwin', renderDaemonLaunchAgent(config(OLD, 'darwin')))).toBe(false)
  })

  it('reads the cron launcher as a boot script: its EXEC, its single @reboot line put back', () => {
    const text = renderLauncherScript(config(OLD), { backend: 'cron', self: BOOT })
    expect(isLauncherScript(text)).toBe(true)
    expect(readDaemonBootExecutable(text)).toBe(OLD)
    const both = crontabWithDaemonLine('MAILTO=x\n', BOOT, { everyMinute: true })
    expect(both).toBe(`MAILTO=x\n${daemonCronLine(BOOT)}\n${daemonCronMinuteLine(BOOT)}\n`)
    expect(cronLineState(both, BOOT, { everyMinute: true })).toBe('ours')
    expect(cronLineState(both, BOOT)).toBe('stale')
    expect(crontabWithDaemonLine(both, BOOT)).toBe(`MAILTO=x\n${daemonCronLine(BOOT)}\n`)
  })
})

describe('the cron manager with the launcher', () => {
  function cronHarness(o: { script: string; launcher?: ReturnType<typeof fakeLauncher>; crontab: string; stateDir?: string; handover?: HandoverAsks }) {
    const files = o.launcher?.files ?? new Map<string, string>()
    files.set(o.stateDir ? `${o.stateDir}/daemon-boot.sh` : BOOT, o.script)
    let crontab = o.crontab
    const events: string[] = []
    let daemonExe = OLD
    const deps: CronServiceDeps = {
      platform: 'linux', home: HOME, uid: 1000, user: 'walnut', path: '/usr/bin:/bin', stateDir: o.stateDir ?? ROOT, runtimeDir: '/tmp/open-walnut',
      run: async (program, args, input) => {
        if (program === 'crontab' && args[0] === '-l') return { code: 0, stdout: crontab, stderr: '' }
        if (program === 'crontab' && args[0] === '-') { crontab = input ?? ''; events.push('crontab'); return { code: 0, stdout: '', stderr: '' } }
        return { code: 0, stdout: 'enabled cron.service\n', stderr: '' }
      },
      writeConfig: async (file, text) => { events.push(`write ${file}`); files.set(file, text) },
      removeConfig: async (file) => { files.delete(file) },
      readConfig: async (file) => files.get(file) ?? null,
      inspectConfig: async (file) => ({ present: files.has(file), owned: files.has(file) }),
      prepareExecutable: async () => ({ executable: NEW, args: ['--service'] }),
      ready: async () => { daemonExe = NEW; return true },
      stay: async () => null,
      ...asksOf(events, o.handover),
      proveBoot: async () => null,
      spawnDetached: async () => { events.push('spawn') },
      serviceDaemon: async () => ({ pid: 4242, executable: daemonExe }),
      supervisor: async () => 4241,
      signal: async (pid, sig) => { events.push(`signal ${pid} ${sig}`) },
      waitGone: async () => true,
      setStop: async () => {},
      ...(o.launcher ? { launcher: o.launcher.control } : {}),
    }
    return { manager: createCronDaemonServiceManager(deps), files, events, crontab: () => crontab }
  }

  /** The same update under the systemd and the cron launcher: what each asks, in order. */
  describe.each(['systemd', 'cron'] as const)('an update of a service that hands over (host_update_handover), %s', (backend) => {
    async function update(answers: HandoverAsks['answers'], handoverAnswer?: Pick<LauncherResult, 'outcome' | 'reason'>) {
      const script = backend === 'cron' ? BOOT : SCRIPT
      const L = fakeLauncher(script, backend, { current: OLD, ...(handoverAnswer ? { handoverAnswer } : {}) })
      const text = renderLauncherScript(config(OLD), { backend, self: script })
      L.files.set(script, text)
      const handover = { answers }
      const h = backend === 'cron'
        ? cronHarness({ script: text, launcher: L, crontab: `${daemonCronLine(BOOT)}\n${daemonCronMinuteLine(BOOT)}\n`, handover })
        : systemdHarness({ unit: renderDaemonSystemdUnit(config(OLD), 'user', { launcher: SCRIPT }), launcher: L, handover })
      const said = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
      const result = await h.manager.update({ scope: backend === 'cron' ? 'cron' : 'user' }).finally(() => said.mockRestore())
      return { result, asked: L.asked.filter((a) => !/^(chmod|reset)$/.test(a)), asks: h.events.filter((e) => e.startsWith('ask')) }
    }

    it('starts the new version beside the running one, which is asked to stop nothing', async () => {
      const r = await update(['handover'], { outcome: 'committed', reason: '' })
      expect(r.result.ok).toBe(true)
      expect(r.asks).toEqual(['ask handover'])
      expect(r.asked).toEqual([`request ${NEW} prepared=false`, 'prepared id1 handover', 'wait id1'])
    })

    it('an older version that drains at once goes the plain way, with one ask', async () => {
      const r = await update(['prepared'])
      expect(r.result.ok).toBe(true)
      expect(r.asks).toEqual(['ask handover'])
      expect(r.asked).toEqual([`request ${NEW} prepared=false`, 'prepared id1', 'wait id1'])
    })

    it('a handover that could not happen leaves the old version serving, then the plain way', async () => {
      const r = await update(['handover', 'prepared'], { outcome: 'failed', reason: 'the new version exited with 76 after 4 s, before it was ready before the old one let go; the old version kept serving' })
      expect(r.result.ok).toBe(true)
      expect(r.asks).toEqual(['ask handover', 'ask plain'])
      expect(r.asked).toEqual([`request ${NEW} prepared=false`, 'prepared id1 handover', 'wait id1', `request ${NEW} prepared=false`, 'prepared id1', 'wait id1'])
    })

    it('a new version that crashed beside the old one is a failed build: it is not tried the plain way, and nothing was stopped', async () => {
      const r = await update(['handover'], { outcome: 'failed', reason: 'the new version exited with 1 before the old one let go; the old version kept serving; the new version is refused for a day' })
      expect(r.asks).toEqual(['ask handover'])
      expect(r.result).toMatchObject({ ok: false, failure: { code: 'launcherRolledBack' } })
      expect((r.result as { failure: { stopped?: boolean } }).failure.stopped).toBeUndefined()
    })
  })

  it('turns the plain boot script into the launcher, adds the minute line, and asks for the switch', async () => {
    const L = fakeLauncher(BOOT, 'cron')
    const h = cronHarness({ script: renderDaemonBootScript(config(OLD)), launcher: L, crontab: `${daemonCronLine(BOOT)}\n` })
    const result = await h.manager.update()
    expect(result.ok).toBe(true)
    expect(isLauncherScript(h.files.get(BOOT)!)).toBe(true)
    expect(launcherSeed(h.files.get(BOOT)!)).toBe(OLD)
    expect(cronLineState(h.crontab(), BOOT, { everyMinute: true })).toBe('ours')
    expect(L.asked).toEqual(['reset', `request ${NEW} prepared=false`, 'chmod', 'prepared id1', 'wait id1'])
  })

  it('walnut daemon restart under the cron launcher says first that the exit is asked for (no probation crash)', async () => {
    const fs = await import('node:fs/promises')
    const os = await import('node:os')
    const stateDir = await fs.mkdtemp(`${os.tmpdir()}/walnut-cron-leaving-`)
    try {
      await fs.mkdir(`${stateDir}/launcher`)
      const h = cronHarness({ script: renderLauncherScript({ ...config(OLD), stateDir }, { backend: 'cron', self: `${stateDir}/daemon-boot.sh` }), crontab: '', stateDir })
      await h.manager.restart()
      expect(h.events).toContain('signal 4242 SIGTERM')
      expect(await fs.readFile(`${stateDir}/launcher/leaving`, 'utf8')).toMatch(/^pid=4242\nreason=restarted by walnut daemon\n/)
    } finally {
      await fs.rm(stateDir, { recursive: true, force: true })
    }
  })

  it('with the experiment off, the launcher becomes the plain boot script and its single line', async () => {
    const h = cronHarness({
      script: renderLauncherScript(config(OLD), { backend: 'cron', self: BOOT }),
      crontab: `${daemonCronLine(BOOT)}\n${daemonCronMinuteLine(BOOT)}\n`,
    })
    const result = await h.manager.update()
    expect(result.ok).toBe(true)
    expect(h.files.get(BOOT)).toBe(renderDaemonBootScript(config(NEW)))
    expect(h.crontab()).toBe(`${daemonCronLine(BOOT)}\n`)
  })
})

describe('the launcher state an older Walnut left behind', () => {
  it('reset() forgets the versions and the pending switch, and keeps the day-long refusals and the last put-back', async () => {
    const fs = await import('node:fs/promises')
    const os = await import('node:os')
    const path = await import('node:path')
    const { createLauncherControl } = await import('../../src/providers/service-launcher-control.js')
    const stateDir = await fs.mkdtemp(path.join(os.tmpdir(), 'walnut-launcher-reset-'))
    try {
      const dir = path.join(stateDir, 'launcher')
      await fs.mkdir(dir)
      for (const name of ['state', 'request', 'result', 'ready', 'bad', 'rollback']) await fs.writeFile(path.join(dir, name), `${name}\n`)
      await createLauncherControl({ stateDir, backend: 'systemd' }).reset()
      expect((await fs.readdir(dir)).sort()).toEqual(['bad', 'rollback'])
    } finally {
      await fs.rm(stateDir, { recursive: true, force: true })
    }
  })
})

describe('waiting for the launcher\'s answer', () => {
  it('waits past its time while the trial still beats and says it is busy, and stops waiting once it does not', async () => {
    const fs = await import('node:fs/promises')
    const os = await import('node:os')
    const { createLauncherControl } = await import('../../src/providers/service-launcher-control.js')
    const stateDir = await fs.mkdtemp(`${os.tmpdir()}/walnut-launcher-wait-`)
    try {
      const dir = `${stateDir}/launcher`
      await fs.mkdir(dir)
      const now = () => Math.floor(Date.now() / 1000)
      await fs.writeFile(`${dir}/state`, `current=${NEW}\ngood=${OLD}\nphase=trial\nsince=${now()}\nrequest=u1\n`)
      await fs.writeFile(`${dir}/service.pid`, `77\n${NEW}\nlstart\n`)
      // A busy beat of another pid (the old daemon's) does not hold the wait.
      await fs.writeFile(`${dir}/heartbeat`, `${now()} ${now() + 600} 76\n`)
      expect(await createLauncherControl({ stateDir, backend: 'systemd', sleep: (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 50))) }).wait('u1', 200)).toBeNull()
      await fs.writeFile(`${dir}/heartbeat`, `${now()} ${now() + 600} 77\n`)
      const L = createLauncherControl({ stateDir, backend: 'systemd', sleep: (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 50))) })
      const answer = L.wait('u1', 200)
      setTimeout(() => void fs.writeFile(`${dir}/result`, `id=u1\noutcome=committed\nexe=${NEW}\nreason=\n`), 600)
      expect(await answer).toMatchObject({ id: 'u1', outcome: 'committed' })
      // Not busy any more: the plain timeout holds.
      await fs.writeFile(`${dir}/heartbeat`, `${now()} 0 77\n`)
      expect(await L.wait('u2', 200)).toBeNull()
    } finally {
      await fs.rm(stateDir, { recursive: true, force: true })
    }
  })
})
