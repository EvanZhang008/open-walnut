/**
 * The leader's `walnut daemon` lines and update scripts with service sets (src/providers/
 * service-set-leader.ts; the experiment host_service_sets).
 *
 * Flag off: every line and script is byte for byte the one trunk rendered: the sha256 values below
 * came from the branch's merge-base with trunk, 2e0ddc8935 (`git merge-base HEAD refs/trunk/main`;
 * review round 2, H-L5), extracted with `git archive` and rendered by the same steps as render()
 * here (notes/ab-leader/render-mb.ts in the task's notes). The six values of the update scripts
 * (tail-*, revive-*, runner*) were pinned again on 2026-12-09, when their sentences began to say
 * "Walnut server": a word diff of the three sources showed no other change. Flag on: the lines
 * name the Walnut (`--walnut <id> --walnut-home <home>`), the scripts watch the set's own service,
 * and a host that prints no `service set:` line keeps today's path (nothing is recorded).
 */
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { installRemoteDaemonService, updateRemoteDaemonService } from '../../src/providers/daemon-service-update.js'
import { reviveScript, tailFunctionLines, updateSnapshotLines, updateTailLines } from '../../src/providers/daemon-update-tail.js'
import { standInScript, standInStartLines } from '../../src/providers/daemon-update-standin.js'
import { launcherScript, runnerScript } from '../../src/providers/daemon-net-update-io.js'
import { probingCheckScript } from '../../src/providers/daemon-update-probation.js'
import { managedUpdateScope, remoteServiceProbePaths, reviveScopeOf } from '../../src/providers/daemon-connection.js'
import {
  helloServiceSet, hostServiceSets, hostServiceSetsWanted, linkStanding, recordServiceSetFrom, serviceSetWords, setServiceConfigPaths,
} from '../../src/providers/service-set-leader.js'
import { updateStoresSettled } from '../../src/providers/daemon-update-store.js'
import { installRootLine } from '../../src/providers/daemon-update-shell.js'

const EXE = '/home/u/.local/share/open-walnut/daemon/versions/x/walnut-daemon-linux-x64'
const V = 'walnut-daemon-abc123'
const WALNUT = '0123456789abcdef0123456789abcdef'
const SET = '0123456789abcdef'
const HOME_DIR = '/home/u/.open-walnut'
const sha = (t: string) => createHash('sha256').update(t).digest('hex')

/** A host that answers like the real CLI would; `head` is what the CLI printed before its JSON. */
function fakeIo(head = '') {
  const lines: string[] = []
  const specs: Array<Record<string, unknown>> = []
  const io = {
    run: async (c: string) => {
      lines.push(c)
      if (c.includes('__daemon --version')) return V
      return head + (c.includes(' status') ? '{"installed":true,"scope":"user"}' : '{"ok":false,"failure":{"message":"x"}}')
    },
    chunk: async () => true,
    serviceUpdate: async (u: Record<string, unknown>) => {
      lines.push(`UPDATE ${JSON.stringify(u)}`)
      specs.push(u)
      return { output: '{"ok":true}', tail: null, ...(head ? { head } : {}) }
    },
  }
  return { io, lines, specs }
}

let env: Record<string, string | undefined>
beforeEach(() => {
  env = { L: process.env.WALNUT_SERVICE_LAUNCHER, S: process.env.WALNUT_HOST_SERVICE_SETS, F: process.env.WALNUT_SERVICE_SET_FILE }
  process.env.WALNUT_SERVICE_LAUNCHER = '0'
})
afterEach(() => {
  const put = (k: string, v: string | undefined) => { if (v === undefined) delete process.env[k]; else process.env[k] = v }
  put('WALNUT_SERVICE_LAUNCHER', env.L); put('WALNUT_HOST_SERVICE_SETS', env.S); put('WALNUT_SERVICE_SET_FILE', env.F)
})

/** The same steps notes/ab-leader/render.ts ran on HEAD. */
async function render(): Promise<Record<string, string>> {
  const out: Record<string, string> = {}
  const { io, lines } = fakeIo()
  await updateRemoteDaemonService({ existing: EXE, binary: null }, V, io, 'user', {})
  await updateRemoteDaemonService({ existing: EXE, binary: null }, V, io, 'cron', { overBusy: true, serve: { home: HOME_DIR, on: false } })
  await installRemoteDaemonService({ existing: EXE, binary: null }, V, io)
  out.lines = lines.join('\n')
  for (const scope of ['user', 'cron'] as const) {
    out[`tail-${scope}`] = updateTailLines({ scope }).join('\n')
    out[`snap-${scope}`] = updateSnapshotLines({ scope }).join('\n')
    out[`fns-${scope}`] = tailFunctionLines({ scope }).join('\n')
    out[`revive-${scope}`] = reviveScript({ scope })
    out[`probing-${scope}`] = probingCheckScript(scope)
  }
  out.standin = standInScript(30)
  out.standinStart = standInStartLines(30).join('\n')
  out.probe = remoteServiceProbePaths().join('\n') + '|' + remoteServiceProbePaths('/x').join('\n')
  const p = remoteServiceProbePaths()
  out.scopes = JSON.stringify([[p[1]], [p[3]], [p[4]], [p[1], p[3]], [p[2]]].map((x) => [reviveScopeOf(x!), managedUpdateScope(x!)]))
  const dir = '/tmp/open-walnut-update.abcdefghij'
  out.runner = runnerScript({ directory: dir, command: 'x', executable: '/x/walnut', tail: { scope: 'user' } })
  out['runner-cron'] = runnerScript({ directory: dir, command: 'x', executable: '/x/walnut', tail: { scope: 'cron' } })
  out.launcher = launcherScript(dir)
  return out
}

/**
 * The merge-base's renderings (flag off), with the one change made on purpose since for every host:
 * the tail's stay and the probation follow a restart on purpose (daemon-self-restart.ts
 * SELF_RESTART_SH, 2026-11-30), which every script built from tailFunctionLines carries, and the
 * tail hands the probation the judged daemon's instance with its pid (the same day). On 2026-12-23
 * the cron start began to name the account (lib/account-env.ts), which each of those carries too. On
 * 2026-12-30 they began to look for a service pinned to /tmp/open-walnut where it serves
 * (daemon-update-shell.ts upLine); a set's own dir is never that one.
 */
const HEAD_SHA: Record<string, string> = {
  lines: '7f611c3b8d8e05a560b0f5ba9291ac0c250579001da6ab71af7991e5190688cf',
  'tail-user': '977973016bbcf3cedf8e5c686f3c6e66f9cf8bf108b971f725e6915dc96d6395',
  'snap-user': '7ccf82425909a13681c8722b5c663e2b3e1a2ebb30cc49273de030d9b0ed18ae',
  'fns-user': '80ce57ca5126d7bb6916153d198d27d5fe2d81c5e93644d75f1d1cee7a189a6e',
  'revive-user': 'd46d5b920bda8162951959487b3e3f841588cdac753e7efe96aa619b1251e49e',
  'probing-user': '47800463b34995f056e43945e7a9409a25c5669e2fa91610487da43f7503ae52',
  'tail-cron': '364f7e53d98c03ee652183fe1bd5dcd6ede61dbef82a00fe3c1ee176ed4a107d',
  'snap-cron': '6a38626ae2e46b176808ca0fa1371112157dd3ab6e5a16946463bab77200964b',
  'fns-cron': '41d795f848044457a3cf78563a7d6b853eee9d1fe5b86a5c746399464afa3e78',
  'revive-cron': '53b5c2e3a8ac5d24cf12ce19f914e833d7c9e1453884ca8b17b0c6a2922fb3cf',
  'probing-cron': 'e9f2899b5a121b1d5bba48fc920eb8ffdb2958460dd2f82da1edb69b6e793a40',
  standin: '49da1f69b9bbd53c2a0e5ee59ff8e455148d875d991688407ab43932948a9cda',
  standinStart: '49c75e0a4c418b7db184468cbb3b5979404cf3ec8e0adb2cb654340c5e49c4b3',
  probe: '488c8b569cfc1dd66ecf0d61dad08804e628371323350726400b0a4fd37ae6f7',
  scopes: '105fbc2db8ecd7837242bbf0118c89255c2ddc8ac47d11e73e55c2474259df84',
  runner: '2c27a1bad5f2573f859bc3369ad0721601951bf49715c9f79fcfa8735e33ca09',
  'runner-cron': '6d412a3a06b14e03109ed4b413c07832f3ecbbef1854cd5e34202172b7097324',
  launcher: '21cdbfcbcb5e42c6b51fd58afdabb14f2c3679c1d77c93b1c9c4651ccedd7ae5',
}

describe('service sets on the leader: flag off', () => {
  it('every line and script is byte for byte the merge-base\'s', async () => {
    const out = await render()
    expect(Object.fromEntries(Object.entries(out).map(([k, t]) => [k, sha(t)]))).toEqual(HEAD_SHA)
  })

  it('the update and install lines, spelled out', async () => {
    const { io, lines } = fakeIo()
    await updateRemoteDaemonService({ existing: EXE, binary: null }, V, io, 'user', {})
    await installRemoteDaemonService({ existing: EXE, binary: null }, V, io)
    const cmds = lines.filter((l) => l.startsWith('UPDATE ') || l.includes('walnut daemon'))
    expect(cmds.map((l) => (l.startsWith('UPDATE ') ? (JSON.parse(l.slice(7)) as { command: string }).command : l))).toEqual([
      `${EXE} walnut daemon update --yes --scope user --executable ${EXE}`,
      `${EXE} walnut daemon install --yes --executable ${EXE} 2>/dev/null || true`,
      `${EXE} walnut daemon status 2>/dev/null || true`,
      `${EXE} walnut daemon uninstall --yes --scope user 2>/dev/null || true`,
    ])
    expect(lines.join('\n')).not.toMatch(/--walnut/)
  })

  it('the experiment reads off by default, and the words are empty without an ask', async () => {
    process.env.WALNUT_HOST_SERVICE_SETS = '0'
    expect(await hostServiceSetsWanted()).toBe(false)
    expect(serviceSetWords(null)).toBe('')
    expect(linkStanding({ set: SET }, '', false)).toBe('unknown')
  })
})

describe('service sets on the leader: flag on', () => {
  const ask = { walnutId: WALNUT, home: HOME_DIR }

  it('the update line names the Walnut and its data dir, the tail watches the set, and the set the host named is told', async () => {
    const { io, specs } = fakeIo('service set: 0123456789abcdef\n')
    const told: Array<string | null> = []
    await updateRemoteDaemonService({ existing: EXE, binary: null }, V, io, 'user', { walnut: ask, set: SET, onServiceSet: (s) => { told.push(s) } })
    expect(specs[0]!.command).toBe(`${EXE} walnut daemon update --yes --scope user --executable ${EXE} --walnut ${WALNUT} --walnut-home ${HOME_DIR}`)
    expect(specs[0]!.set).toBe(SET)
    expect(told).toEqual([SET])
  })

  it('the serve words still come first, then the set words', async () => {
    process.env.WALNUT_SERVICE_LAUNCHER = '1'
    const { io, specs } = fakeIo('service set: default\n')
    const told: Array<string | null> = []
    await updateRemoteDaemonService({ existing: EXE, binary: null }, V, io, 'user', { serve: { home: HOME_DIR, on: true }, walnut: ask, onServiceSet: (s) => { told.push(s) } })
    expect(specs[0]!.command).toBe(`${EXE} walnut daemon update --yes --scope user --executable ${EXE} --launcher --serve ${HOME_DIR} --walnut ${WALNUT} --walnut-home ${HOME_DIR}`)
    expect(told).toEqual([''])
  })

  it('a host that prints no `service set:` line is told as null (nothing changes)', async () => {
    const { io } = fakeIo()
    const told: Array<string | null> = []
    await updateRemoteDaemonService({ existing: EXE, binary: null }, V, io, 'user', { walnut: ask, onServiceSet: (s) => { told.push(s) } })
    expect(told).toEqual([null])
  })

  it('the install, its status and its clean-up uninstall all name the Walnut; the set comes back', async () => {
    const { io, lines } = fakeIo('service set: 0123456789abcdef\n')
    const r = await installRemoteDaemonService({ existing: EXE, binary: null }, V, io, { walnut: ask })
    const cli = lines.filter((l) => l.includes('walnut daemon'))
    expect(cli.length).toBe(3)
    for (const l of cli) expect(l).toContain(` --walnut ${WALNUT} --walnut-home ${HOME_DIR} 2>/dev/null || true`)
    expect(r.serviceSet).toBe(SET)
  })

  it('the scripts name the set\'s own unit, label and install root; the default set renders as before', () => {
    const tail = updateTailLines({ scope: 'user', set: SET }).join('\n')
    expect(tail).toContain(`open-walnut-daemon-${SET}.service`)
    expect(tail).toContain(`dev.openwalnut.session-daemon.${SET}`)
    expect(tail).toContain(`.open-walnut-host/walnuts/${SET}/daemon`)
    expect(updateTailLines({ scope: 'user', set: '' }).join('\n')).toBe(updateTailLines({ scope: 'user' }).join('\n'))
    expect(standInScript(30, SET)).toContain(`walnut daemon handback --yes --scope user --walnut ${SET}`)
    expect(probingCheckScript('cron', SET)).toContain(`walnuts/${SET}/daemon`)
    expect(reviveScript({ scope: 'user', set: SET })).toContain(`dev.openwalnut.session-daemon.${SET}`)
  })

  it('the probe paths and scopes read the set\'s own config files', () => {
    const paths = remoteServiceProbePaths('/x', SET)
    expect(paths).toEqual(['/x/daemon.service', ...setServiceConfigPaths(SET).linux, ...setServiceConfigPaths(SET).darwin])
    expect(paths.join('\n')).toContain(`open-walnut-daemon-${SET}.service`)
    const { linux: [user, , cron] } = setServiceConfigPaths(SET)
    expect(managedUpdateScope([user!], SET)).toBe('user')
    expect(managedUpdateScope([cron!], SET)).toBe('cron')
    // The default's files say nothing about the set's service.
    expect(managedUpdateScope([remoteServiceProbePaths()[1]!], SET)).toBe(null)
    expect(reviveScopeOf([user!], SET)).toBe('user')
  })

  it('the words: a walnut id that names no set or a home that is not plain gives none', () => {
    expect(serviceSetWords(ask)).toBe(` --walnut ${WALNUT} --walnut-home ${HOME_DIR}`)
    expect(serviceSetWords({ walnutId: 'nothex', home: HOME_DIR })).toBe('')
    expect(serviceSetWords({ walnutId: WALNUT, home: 'relative' })).toBe('')
    expect(serviceSetWords({ walnutId: WALNUT, home: '/a\nb' })).toBe('')
    expect(serviceSetWords({ walnutId: WALNUT, home: "/it's" })).toBe(` --walnut ${WALNUT} --walnut-home '/it'\\''s'`)
  })

  it('standing: default, own, shared and unknown', () => {
    expect(linkStanding(null, '', true)).toBe('unknown')
    expect(linkStanding({ set: '' }, '', true)).toBe('default')
    expect(linkStanding({ set: SET }, SET, true)).toBe('own')
    expect(linkStanding({ set: SET }, '', true)).toBe('shared')
    expect(linkStanding({ set: SET }, 'fedcba9876543210', true)).toBe('shared')
    expect(helloServiceSet({ serviceSet: SET })).toBe(SET)
    expect(helloServiceSet({})).toBe('')
    expect(helloServiceSet({ serviceSet: 'BAD' })).toBe('')
  })

  it('the set a line named is kept per place; an older host\'s output keeps nothing', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'set-store-'))
    process.env.WALNUT_SERVICE_SET_FILE = path.join(dir, 'sets.json')
    try {
      expect(await recordServiceSetFrom('ssh:h', '{"ok":true}')).toBe(null)
      expect(await hostServiceSets.read('ssh:h')).toBe(null)
      expect(await recordServiceSetFrom('ssh:h', 'service set: 0123456789abcdef\n{}', '/home/u/.open-walnut-host/walnuts/0123456789abcdef/rt')).toBe(SET)
      // A later line of the same set keeps the runtime dir it learned.
      await recordServiceSetFrom('ssh:h', 'service set: 0123456789abcdef\n{}')
      await updateStoresSettled()
      expect(await hostServiceSets.read('ssh:h')).toMatchObject({ set: SET, runtimeDir: '/home/u/.open-walnut-host/walnuts/0123456789abcdef/rt' })
      await recordServiceSetFrom('ssh:h', 'service set: default\n{}')
      expect((await hostServiceSets.read('ssh:h'))?.set).toBe('')
    } finally { fs.rmSync(dir, { recursive: true, force: true }) }
  })
})

describe('the latest-update marker is per service set (review round 1, should-fix 1)', () => {
  const DEFAULT = '"/tmp/open-walnut-update-latest-$(id -u)"'
  const OWN = `"/tmp/open-walnut-update-latest-$(id -u)-${SET}"`
  const dir = '/tmp/open-walnut-update.abcdefghij'
  it('a set\'s runner, launcher, revive and stand-in use its own marker; the default keeps today\'s name', () => {
    const runner = (set?: string) => runnerScript({ directory: dir, command: 'x', executable: '/x/walnut', tail: { scope: 'user', ...(set ? { set } : {}) } })
    expect(runner(SET)).toContain(`L=${OWN}`)
    expect(runner()).toContain(`L=${DEFAULT}`)
    expect(launcherScript(dir, undefined, SET)).toContain(`L=${OWN}`)
    expect(launcherScript(dir)).toContain(`L=${DEFAULT}`)
    expect(reviveScript({ scope: 'user', set: SET })).toContain(`L=${OWN}`)
    expect(reviveScript({ scope: 'user' })).toContain(`L=${DEFAULT}`)
    expect(standInScript(30, SET)).toContain(`L=\${3:-${OWN}}`)
    expect(standInScript(30)).toContain(`L=\${3:-${DEFAULT}}`)
    // One set's marker never reads as the other's.
    expect(runner(SET)).not.toContain(`L=${DEFAULT}`)
  })
})

describe('a set\'s launcher waits on its own probation (review round 2, H-L1)', () => {
  it('the launcher reads the set\'s install root, not the default\'s; the default renders as before', () => {
    const dir = '/tmp/open-walnut-update.abcdefghij'
    expect(launcherScript(dir, undefined, SET)).toContain(installRootLine(SET))
    expect(launcherScript(dir, undefined, SET)).not.toContain(installRootLine())
    expect(launcherScript(dir)).toContain(installRootLine())
  })
})
