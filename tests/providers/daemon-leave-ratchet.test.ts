/**
 * Every per-home state a daemon keeps says what a Walnut that leaves the daemon does with it
 * (src/providers/daemon-leave.ts): a duty the daemon carries out by itself is turned off there by
 * every leaver, anything else says why it may stay. 2026-11-29: a service set move emptied this
 * Walnut's triggers, plugin jobs and follower on the shared daemon it left, but not its bridge, and
 * the two daemons took the companion's bridge from each other every ~1.5 s, 68,000 times in a day.
 *
 * The per-home state is enumerated from the source two ways:
 *   - the commands that set it: every `.configure` / `.sync` command the daemon takes (its command
 *     switch and table, tests/helpers/daemon-runtime-text.ts), `host.slice`, `leader.spawnTemplate`,
 *     and every leader push of daemon-connection.ts LEADER_ONLY_COMMANDS. A daemon's in-memory
 *     per-home registries are filled only by these, so a new one arrives with its command;
 *   - the files: every site in src/providers that keys a file or dir by a home
 *     (`walnutScope.dirFor/scopeDirs/keyOf(`, `deps.keyOf(`, a `'walnuts'` dir), counted per module.
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { HOME_FILE_SITES, LEADER_ITEM_COMMANDS, LEAVING_DUTIES, SWITCH_DROPS, type LeavingDutyId } from '../../src/providers/daemon-leave.js'
import { DAEMON_TWIN_STATE } from '../../src/providers/daemon-twin-state.js'
import { LEADER_ONLY_COMMANDS } from '../../src/providers/daemon-connection.js'
import { dropWalnutScope, stopFollowerThere, type MoveCheckLink } from '../../src/providers/service-set-move-checks.js'
import { setHoldKind } from '../../src/providers/service-set-hold.js'
import { dropOwnDaemonDuties } from '../../src/core/leader/switch/host-follow.js'
import { holdOwnBridge } from '../../src/core/leader/own-bridge-hold.js'
import { daemonCommandNames } from '../helpers/daemon-runtime-text.js'

const ROOT = path.resolve(import.meta.dirname, '..', '..')
const PROVIDERS = path.join(ROOT, 'src/providers')
const HOME = '/home/u/.open-walnut'
const WALNUT = '0123456789abcdef0123'
const DUTY_IDS = Object.keys(LEAVING_DUTIES) as LeavingDutyId[]
/** The rule every message here states. */
const RULE = 'Any daemon command that writes state the daemon acts on by itself (on a clock, or dialling out), whatever its name, must say what a leaving Walnut does with it: a leaving duty (daemon-leave.ts LEAVING_DUTIES), the state it writes into, or why it may stay (daemon-twin-state.ts leave, daemon-leave.ts LEADER_ITEM_COMMANDS).'

/** The commands that set what a daemon keeps per Walnut. */
function perHomeCommands(): string[] {
  const fromDaemon = daemonCommandNames().filter((c) => /\.(configure|sync)$/.test(c) || c === 'host.slice' || c === 'leader.spawnTemplate')
  return [...new Set([...fromDaemon, ...LEADER_ONLY_COMMANDS])].sort()
}

/** The scope helper itself and the service sets' own dirs (a set, not a Walnut's home on a daemon). */
const NOT_A_HOME_STATE = new Set(['walnut-scope-core.ts', 'service-set.ts', 'net-config-core.ts'])
const HOME_SITE = /(walnutScope|deps)\.(dirFor|scopeDirs|keyOf)\(|'walnuts'/g

/** Sites per module that key a file or dir by a home, comment lines left out. */
function homeFileSites(): Record<string, number> {
  const out: Record<string, number> = {}
  for (const f of fs.readdirSync(PROVIDERS).filter((x) => x.endsWith('.ts')).sort()) {
    if (NOT_A_HOME_STATE.has(f)) continue
    const code = fs.readFileSync(path.join(PROVIDERS, f), 'utf8').replace(/^\s*(\/\/|\*|\/\*).*$/gm, '')
    const n = code.match(HOME_SITE)?.length ?? 0
    if (n > 0) out[f] = n
  }
  return out
}

/** A link to a daemon that takes everything, recording what it was sent. */
function recordingLink() {
  const sent: Array<{ cmd: string; params: Record<string, unknown> }> = []
  const link: MoveCheckLink = {
    hostKey: 'h', home: HOME,
    send: async (cmd, params) => {
      sent.push({ cmd, params })
      return cmd === 'server.status' ? { ok: true, status: { state: 'off' } } : { ok: true }
    },
    hasCapability: () => true,
    workUnderWay: () => 0,
    walnutId: async () => WALNUT,
  }
  return { link, sent }
}

afterEach(() => { holdOwnBridge(false) })

describe('what a Walnut that leaves a daemon does with each per-home state there', () => {
  it('every command that sets per-home state says it: a leaving duty, why it stays, or the state it writes into', () => {
    const cmds = perHomeCommands()
    expect(cmds.length).toBeGreaterThan(15)
    const missing = cmds.filter((c) => !DAEMON_TWIN_STATE[c] && !LEADER_ITEM_COMMANDS[c])
    expect(missing, `${RULE} Not said yet: ${missing.join(', ')}`).toEqual([])
    // Commands whose name the enumeration cannot see that write state: listed by hand (review of the
    // bridge-off fix). Each is one the daemon takes.
    const taken = new Set(daemonCommandNames())
    for (const cmd of ['cron.supervision', 'triggers.state.seed', 'taskdir.ensure']) {
      expect(LEADER_ITEM_COMMANDS[cmd], `${RULE} ${cmd}`).toBeDefined()
      expect(taken.has(cmd), cmd).toBe(true)
    }
    for (const [cmd, item] of Object.entries(LEADER_ITEM_COMMANDS)) {
      if ('into' in item) expect(DAEMON_TWIN_STATE[item.into], `${cmd} writes into ${item.into}`).toBeDefined()
      else expect(('once' in item ? item.once : item.stays).length, cmd).toBeGreaterThan(10)
    }
  })

  it('a state that acts by itself names the leaving duty of its own command; every other says why it stays', () => {
    for (const [cmd, entry] of Object.entries(DAEMON_TWIN_STATE)) {
      if (typeof entry.leave === 'string') expect(LEAVING_DUTIES[entry.leave].cmd, cmd).toBe(cmd)
      else expect(entry.leave.stays.length, cmd).toBeGreaterThan(20)
    }
    // Each duty is some state's leave: no duty that nothing names, none named twice.
    const named = Object.values(DAEMON_TWIN_STATE).map((e) => e.leave).filter((l): l is LeavingDutyId => typeof l === 'string')
    expect(named.sort()).toEqual([...DUTY_IDS].sort())
  })

  it('every module that keys a file by a home is listed with its sites and what that state is', () => {
    const want = Object.fromEntries(Object.entries(HOME_FILE_SITES).map(([f, e]) => [f, e.sites]))
    const found = homeFileSites()
    const moved = [...new Set([...Object.keys(want), ...Object.keys(found)])].filter((f) => want[f] !== found[f])
      .map((f) => `${f}: ${want[f] ?? 'not listed'} -> ${found[f] ?? 0} sites${HOME_FILE_SITES[f] && typeof HOME_FILE_SITES[f]!.state !== 'string' ? ` (read its stays reason again: is "${(HOME_FILE_SITES[f]!.state as { stays: string }).stays}" still true of every site?)` : ''}`)
    expect(moved, `a per-home file or dir was added or removed: list it in daemon-leave.ts HOME_FILE_SITES (a leaving duty, or why it stays) and update its count. ${moved.join('; ')}`).toEqual([])
    for (const [f, e] of Object.entries(HOME_FILE_SITES)) {
      if (typeof e.state === 'string') expect(LEAVING_DUTIES[e.state], f).toBeDefined()
      else expect(e.state.stays.length, f).toBeGreaterThan(20)
    }
  })

  it('a service set move turns every leaving duty off on the daemon it leaves, for its home', async () => {
    const { link, sent } = recordingLink()
    await stopFollowerThere(link, async () => {})
    await dropWalnutScope(link)
    for (const id of DUTY_IDS) {
      const duty = LEAVING_DUTIES[id]
      expect(sent.find((s) => s.cmd === duty.cmd)?.params, `${id}: the move must turn it off (${duty.acts})`).toEqual(duty.off(HOME, WALNUT))
    }
  })

  it('while the move holds the link, a push of any leaving duty waits, so none is turned back on there before the flip', () => {
    for (const id of DUTY_IDS) expect(setHoldKind(LEAVING_DUTIES[id].cmd, {}), id).toBe('wait')
  })

  it('the leader switch\'s old machine turns its part of the same list off on its own daemon', async () => {
    const sent: Array<{ cmd: string; params: Record<string, unknown> }> = []
    const r = await dropOwnDaemonDuties({ home: HOME, daemon: { send: async (cmd, params) => { sent.push({ cmd, params }); return { ok: true } } } })
    expect(r).toEqual({ ok: true, triggers: true, bridge: true })
    expect(sent).toEqual(SWITCH_DROPS.map((id) => ({ cmd: LEAVING_DUTIES[id].cmd, params: LEAVING_DUTIES[id].off(path.resolve(HOME), '') })))
    expect(SWITCH_DROPS).toEqual(['triggers', 'bridge'])
  })
})
