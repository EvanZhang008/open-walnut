/**
 * What a leader switch tells this host service in its settings (the spec's `settings`, which the
 * daemon hands this server in each view of its follower link). The old leader's host service after a
 * switch gets no config copy (core/leader/switch/host-follow.ts oldMachineHostServiceSpec), so these
 * words are how the switch turns on what it needs there:
 *
 *   leaderRelay     the leader relay (leader-relay-entry.ts): this machine's processes reach the leader
 *                   over this server's follower link (a switch begun here, the leader machine's witness
 *                   door for a candidate). Behind the experiment `switchable_leader`: read from this
 *                   server's config copy, or this word. Off, its socket is closed and removed. The same
 *                   switch also parks witness relay streams at the companion over this machine's bridge
 *                   (witness-relay.ts), when this server opens the witness door (capability witness-door)
 *                   and this machine keeps a witness of this Walnut: a candidate that can dial only the
 *                   companion reaches this machine's witness through it, whatever any leader's server does.
 *   dialLeaderDoor  this service runs its session side and dials the leader's door with the credential
 *                   the switch left on this machine (core/session-channel/switch.ts noteServiceSettings:
 *                   a host with no config copy follows this word; host-switch-follow.ts starts the side).
 */
import { log } from '../logging/index.js'
import { experimentalEnabled } from '../core/experimental.js'
import { noteServiceSettings } from '../core/session-channel/switch.js'
import type { FollowerLink } from '../core/link/follower-link.js'
import type { LeaderRelayListener } from './leader-relay-entry.js'
import type { RelayParker } from '../core/leader/switch/witness-relay.js'

export interface LeaderSwitchSettingsDeps {
  env: { daemonDir?: string | null; walnutId?: string | null; label: string }
  link: Pick<FollowerLink, 'view' | 'openStream' | 'linkState'>
}

export interface LeaderSwitchSettings {
  /** A view of the follower link came: its settings are read now. */
  onView(settings: Record<string, unknown> | null | undefined): void
  /** Read the relay's switch again (at start and with every report). */
  refresh(): void
  stop(): Promise<void>
}

export function followLeaderSwitchSettings(d: LeaderSwitchSettingsDeps): LeaderSwitchSettings {
  const { env, link } = d
  let stopped = false
  const relay: { on: boolean; listener: LeaderRelayListener | null; parker: RelayParker | null; busy: Promise<void> | null } = { on: false, listener: null, parker: null, busy: null }
  const say = (level: 'info' | 'warn', msg: string, data?: Record<string, unknown>) => log.web[level](msg, { host: env.label, ...data })
  const refresh = (): void => {
    if (!env.daemonDir || !env.walnutId || relay.busy) return
    const { daemonDir, walnutId } = env
    relay.busy = (async () => {
      const c = await (await import('../core/config-manager.js')).getConfig()
      const told = (link.view()?.view as { settings?: Record<string, unknown> } | undefined)?.settings?.leaderRelay === true
      const on = (experimentalEnabled(c.experimental, 'switchable_leader') || told) && !stopped
      if (on && !relay.listener) {
        const [{ listenLeaderRelay }, { leaderRelaySocketPath }] = await Promise.all([import('./leader-relay-entry.js'), import('../lib/leader-relay-names.js')])
        const l = await listenLeaderRelay({
          openToLeader: () => link.openStream('primary', 'leader-relay'),
          linked: () => link.linkState() === 'following',
          log: say,
        }, { socketPath: leaderRelaySocketPath(daemonDir, walnutId), uid: typeof process.getuid === 'function' ? process.getuid() : null })
        if (stopped) await l?.close()
        else relay.listener = l
      } else if (!on && relay.listener) {
        const l = relay.listener
        relay.listener = null
        await l.close()
      }
      // Off, it still parks for a witness that holds a record of this Walnut, and answers there only what lets that
      // record's machine stand down (witness-relay.ts startHostWitnessRelay holderOnly; docs/reference/leader-switch.md,
      // "A witness while the experiment is off"); without the capability nothing is looked at, and the look is a file check.
      relay.on = on
      const keepsRecord = async (): Promise<boolean> => {
        const [{ witnessRoot }, { witnessRecordFilesHere }] = await Promise.all([import('../core/leader/switch/machine-id.js'), import('../lib/witness-record-files.js')])
        return witnessRecordFilesHere(witnessRoot(), walnutId).length > 0
      }
      const park = !stopped && (await import('../core/capabilities.js')).hasCapability('witness-door') && (on || await keepsRecord())
      if (park && !relay.parker) {
        const { startHostWitnessRelay, WITNESS_RELAY_PURPOSE } = await import('../core/leader/switch/witness-relay.js')
        const p = startHostWitnessRelay({ walnutId, open: () => link.openStream('companion', WITNESS_RELAY_PURPOSE), holderOnly: () => !relay.on, log: say })
        if (stopped) p.stop()
        else relay.parker = p
      } else if (!park && relay.parker) {
        relay.parker.stop()
        relay.parker = null
      }
    })().catch(() => { /* the next report reads it again */ }).finally(() => { relay.busy = null })
  }
  return {
    onView(settings) {
      noteServiceSettings(settings)
      if (settings?.leaderRelay === true && !relay.listener) refresh()
    },
    refresh,
    async stop() {
      stopped = true
      await relay.busy?.catch(() => {})
      await relay.listener?.close()
      relay.listener = null
      relay.parker?.stop()
      relay.parker = null
    },
  }
}
