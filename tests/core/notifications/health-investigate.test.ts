/**
 * Walnut Health looks into its own errors (src/core/notifications/health-investigate.ts and
 * the health monitor's `health.errors` alarm). An agent investigates each recurring error and
 * makes the safe fixes itself; the person is told only when something may really be wrong.
 *
 *  - only Walnut Health's open errors that keep happening count, per category, so a category
 *    is one investigation however many errors it holds;
 *  - the alarm is one instance per category and files a fix task (the engine's own rules);
 *  - the brief lists that category's errors and says what the agent may do alone and what
 *    goes to the person as a possible problem.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { categorySlug, keepHappeningByCategory, KEEPS_HAPPENING_MS } from '../../../src/core/notifications/health-investigate.js'
import { hostCauseKey, outageCardKey } from '../../../src/core/notifications/error-cause.js'
import { builtinAlarm } from '../../../src/core/health-monitor/alarms.js'
import { fixBrief } from '../../../src/core/health-monitor/brief.js'
import type { NotificationRecord } from '../../../src/core/notifications/store.js'

const now = Date.UTC(2026, 10, 17, 5, 0, 0)
const rec = (over: Partial<NotificationRecord>): NotificationRecord => ({
  id: over.dedupKey ?? 'x', kind: 'operation-error', severity: 'error', title: 'An error', timestamp: now - 60_000,
  read: false, dedupKey: 'x', ...over,
})

describe('open for 30 minutes means 30 awake minutes', () => {
  // 2026-11-28: the Mac slept with a dark wake every 7 to 15 minutes; an error card opened in one
  // dark wake read as open for half an hour two wakes later, with a minute or two of it awake.
  const opened = now - KEEPS_HAPPENING_MS - 60_000
  const card = rec({ dedupKey: 's', category: 'Sessions', title: 'Host not reachable yet', timestamp: opened, lastTimestamp: now - 30_000 })

  it('an error open across a sleep is not counted for the time asleep', () => {
    const mostlyAsleep = (from: number, to: number) => (to - from) - (KEEPS_HAPPENING_MS - 2 * 60_000)
    expect(keepHappeningByCategory([card], now, mostlyAsleep)).toEqual([])
  })

  it('the same error open 31 awake minutes is counted', () => {
    const awake = (from: number, to: number) => to - from
    expect(keepHappeningByCategory([card], now, awake).map(g => g.rows.map(r => r.dedupKey))).toEqual([['s']])
  })

  it('one that happened three times is counted however long it was open', () => {
    const asleep = () => 0
    const three = rec({ ...card, dedupKey: 't', occurrences: 3 })
    expect(keepHappeningByCategory([three], now, asleep).map(g => g.rows.map(r => r.dedupKey))).toEqual([['t']])
  })
})

describe('which errors an agent looks into', () => {
  const groups = keepHappeningByCategory([
    rec({ dedupKey: 'a', category: 'Sessions', title: 'Delivery failed', occurrences: 4 }),
    rec({ dedupKey: 'b', category: 'Sessions', title: 'Resume failed', timestamp: now - KEEPS_HAPPENING_MS - 1 }),
    rec({ dedupKey: 'c', category: 'Sessions', title: 'Once, just now' }),
    rec({ dedupKey: 'd', category: 'Data & Sync', occurrences: 9, resolved: 'recovered' }),
    rec({ dedupKey: 'e', category: 'Mail', occurrences: 9, needsYou: 'sign-in' }),
    rec({ dedupKey: 'f', recoveryKey: 'backup', occurrences: 5 }),
    rec({ dedupKey: 'g', category: 'Sessions', occurrences: 9, timestamp: now - 2 * 86_400_000 }),
    rec({ dedupKey: 'h', category: 'Sessions', occurrences: 9, fix: { taskId: 't-fix' } as never }),
  ], now)

  // An info item, such as an offer to run a host as one Walnut service, can stay open for long without any fault, so it must not ring the alarm.
  it('never a state an item only informs of, however long it is open; a warning still counts', () => {
    const open = { category: 'Sessions', timestamp: now - KEEPS_HAPPENING_MS - 60_000, lastTimestamp: now - 60_000 }
    const said = rec({ ...open, dedupKey: 'one-service-offer:devbox', severity: 'info', occurrences: 9 })
    const warned = rec({ ...open, dedupKey: 'w', severity: 'warning' })
    expect(keepHappeningByCategory([said, warned], now).map(g => g.rows.map(r => r.dedupKey))).toEqual([['w']])
  })

  // Each server start can report the same host outage again, so those repeats must not ring this alarm as well as host.down.
  it('never the outage of a host the host.down alarm watches; one nobody else looks into, or a session\'s own error, still counts', () => {
    const outage = (host: string, over: Partial<NotificationRecord> = {}) => rec({
      category: 'Sessions', occurrences: 3, causeKey: hostCauseKey(host), recoveryKey: hostCauseKey(host),
      dedupKey: outageCardKey(hostCauseKey(host)), title: `Cannot connect to ${host}`, ...over,
    })
    const cards = [
      outage('laptop'),
      outage('found-host'),
      outage('laptop', { origin: 'replica', title: 'the companion\'s own' }),
      outage('laptop', { dedupKey: 'logerr:s1', title: 'a session\'s own error' }),
    ]
    const counted = keepHappeningByCategory(cards, now, (a, b) => b - a, (host) => host === 'laptop').flatMap(g => g.rows.map(r => r.title))
    expect(counted.sort()).toEqual(['Cannot connect to found-host', 'a session\'s own error', 'the companion\'s own'])
  })

  it('counts open Walnut Health errors that keep happening, one group per category', () => {
    expect(groups.map(g => [g.slug, g.rows.map(r => r.dedupKey)])).toEqual([
      ['sessions', ['a', 'b']],
      ['data-sync', ['f']],
    ])
  })

  it('never an error that is the person\'s, one that ended, one seen once just now, one not seen for days, or one a repair session has', () => {
    const keys = groups.flatMap(g => g.rows.map(r => r.dedupKey))
    expect(keys).not.toContain('g')
    expect(keys).not.toContain('h')
    expect(keys).not.toContain('c')
    expect(keys).not.toContain('d')
    expect(keys).not.toContain('e')
  })

  it('a category is a label value the alarm can carry', () => {
    expect(categorySlug('Data & Sync')).toBe('data-sync')
    expect(categorySlug('Phone app')).toBe('phone-app')
    expect(categorySlug('???')).toBe('other')
  })
})

describe('the alarm and its brief', () => {
  const def = builtinAlarm('health.errors')!

  it('is one instance per category and files a fix task', () => {
    expect(def.metric).toBe('health.errors{category=*}')
    expect(def.action.then).toBe('fix-task')
  })

  it('tells the agent what it may do alone, and how a possible problem reaches the person', () => {
    const brief = fixBrief({
      def, now, rows: [], hours: {}, reason: '1 error kept happening',
      inst: { id: 'health.errors{category=sessions}', defId: def.id, labels: { category: 'sessions' }, state: 'ALARM', since: now, value: 1, evaluatedAt: now, history: [], actions: [] },
    })
    expect(brief).toContain('safe and can be undone')
    expect(brief).toContain('Possible problem:')
    expect(brief).toContain('NEED_ACTION')
    expect(brief).toMatch(/credentials|money/)
  })
})

describe('a remote host that stays down is looked into (host-down-gauge.ts)', async () => {
  const { walnutHostDown, hostDownReading } = await import('../../../src/core/hosts/host-down-gauge.js')
  const s = (over: Record<string, unknown>) => ({ host: 'box-one', connected: false, phase: 'failed', ...over }) as never

  it('counts a host down for a reason Walnut has to clear', () => {
    // A host on the host network whose daemon does not answer has the kind `daemon`.
    expect(walnutHostDown(s({ kind: 'daemon' }))).toBe(true)
    expect(walnutHostDown(s({ phase: 'reconnecting', lastKind: 'timeout' }))).toBe(true)
  })

  it('never a login of the person\'s, a host that is up or connecting, or one only found in ~/.ssh/config', () => {
    expect(walnutHostDown(s({ kind: 'cert_expired' }))).toBe(false)
    expect(walnutHostDown(s({ connected: true, phase: 'connected' }))).toBe(false)
    expect(walnutHostDown(s({ phase: 'tunnel' }))).toBe(false)
    expect(walnutHostDown(s({ kind: 'daemon', discovered: true }))).toBe(false)
  })

  it('a host already down stays down through every phase of a dial that is still running', () => {
    // An unreachable host is dialled again and again and spends part of each dial in `tunnel`;
    // a count taken during a dial must not read 0, or the alarm clears while the host is still down.
    const prev = s({ kind: 'unreachable' })
    // Every connect phase, read from the union, so a new phase is held to this too.
    const src = readFileSync(join(process.cwd(), 'src/providers/daemon-connection.ts'), 'utf8')
    const start = src.indexOf('export type DaemonConnectPhase =')
    const lines = src.slice(start).split('\n').slice(1)
    const union = lines.slice(0, lines.findIndex((l) => !/^\s*(\||\/\/|$)/.test(l))).join('\n')
    const phases = [...union.matchAll(/\|\s*'([a-z_]+)'/g)].map((m) => m[1])
    expect(phases).toContain('tunnel')
    for (const phase of [...phases, 'queued']) {
      const expected = phase !== 'connected'
      expect([phase, walnutHostDown(s({ phase }), prev)]).toEqual([phase, expected])
    }
    // Only connecting, or switching the host off, clears it; a first dial with no down count is not down.
    expect(walnutHostDown(s({ connected: true, phase: 'connected' }), prev)).toBe(false)
    expect(walnutHostDown(s({ phase: 'off' }), prev)).toBe(false)
    expect(walnutHostDown(s({ phase: 'tunnel' }), null)).toBe(false)
    // A dial that learns it is now the person's to clear (a login) is not Walnut's any more.
    expect(walnutHostDown(s({ phase: 'reconnecting', lastKind: 'cert_expired' }), prev)).toBe(false)
    // Not down and nothing failed that a count saw (a first dial, the minutes after a restart):
    // no sample, never a 0 that would read as "up" for a whole period. Only a settled phase is 0.
    const settled = ['connected', 'failed', 'reconnecting', 'off']
    for (const phase of [...phases, 'queued', 'off']) {
      expect([phase, hostDownReading(s({ phase, connected: phase === 'connected' }), false, false)])
        .toEqual([phase, settled.includes(phase) ? 0 : null])
    }
    expect(hostDownReading(s({ phase: 'tunnel' }), true, false)).toBe(1)
    expect(hostDownReading(s({ phase: 'tunnel' }), true, true)).toBe(0)
    expect(hostDownReading(s({ phase: 'tunnel', discovered: true }), false, false)).toBe(0)
  })

  it('never a laptop that is simply asleep or off, and every failure kind is sorted into sleep or fault', async () => {
    // A sleeping laptop is not a fault, so it must not open a fix task.
    const { mayBeAsleep, MAY_SLEEP_KINDS } = await import('../../../src/core/hosts/host-down-gauge.js')
    const laptop = { kind: 'laptop', alwaysOn: null }
    expect(mayBeAsleep({ kind: 'unreachable' }, laptop)).toBe(true)
    expect(mayBeAsleep({ lastKind: 'timeout' }, { kind: 'laptop', alwaysOn: false })).toBe(true)
    // A laptop kept always on that has been silent past a sleep cycle, a dev box, or a laptop whose
    // daemon broke is still looked into.
    expect(mayBeAsleep({ kind: 'unreachable' }, { kind: 'laptop', alwaysOn: true })).toBe(false)
    expect(mayBeAsleep({ kind: 'unreachable' }, { kind: 'private-cloud-vm', alwaysOn: null })).toBe(false)
    expect(mayBeAsleep({ kind: 'daemon' }, laptop)).toBe(false)
    expect(mayBeAsleep({}, laptop)).toBe(false)
    // A down host's fleet reading is stale, so capabilities lose its uptime: the last week still counts.
    const { keptOnLastWeek } = await import('../../../src/core/hosts/host-down-gauge.js')
    expect(keptOnLastWeek([{ days: 1, minutes: 1440, online: 0.2 }, { days: 7, minutes: 10080, online: 0.99 }], 0.95)).toBe(true)
    expect(keptOnLastWeek([{ days: 7, minutes: 10080, online: 0.6 }], 0.95)).toBe(false)
    expect(keptOnLastWeek([{ days: 7, minutes: 600, online: 1 }], 0.95)).toBe(false)
    expect(keptOnLastWeek(undefined, 0.95)).toBe(false)
    // A new failure kind must be sorted: does a sleeping machine give it? Add it to one list.
    const src = readFileSync(join(process.cwd(), 'src/core/sessions/host-connect-hint.ts'), 'utf8')
    const start = src.indexOf('export type HostConnectErrorKind =')
    // The union ends at the first line that is neither a member nor a comment.
    const lines = src.slice(start).split('\n').slice(1)
    const end = lines.findIndex((l) => !/^\s*(\||\/\/|$)/.test(l))
    const union = lines.slice(0, end).join('\n')
    const kinds = [...union.matchAll(/\|\s*'([a-z_]+)'/g)].map((m) => m[1])
    expect(kinds.length).toBeGreaterThan(10)
    const faultEvenAsleep = ['auth', 'host_key', 'cert_expired', 'agent_missing', 'proxy_login', 'proxy', 'shell_noise',
      'dns', 'refused', 'runtime', 'not_linux', 'daemon', 'ephemeral', 'listing', 'cloud_update', 'cloud_exec_off',
      'cloud_other_mac', 'cloud_tunnel', 'unknown']
    const unsorted = kinds.filter((k) => !(MAY_SLEEP_KINDS as readonly string[]).includes(k) && !faultEvenAsleep.includes(k))
    expect(unsorted).toEqual([])
  })

  it('a period with no sample (state not known yet) neither rings nor recovers the alarm', async () => {
    const { evaluateAlarm, indexRows, MINUTE_MS } = await import('../../../src/core/health-monitor/evaluate.js')
    const def = builtinAlarm('host.down')!
    const key = 'host.down{host=home-pc}'
    const now = Date.parse('2026-12-04T15:00:00Z')
    // One row a minute for 30 minutes; `minute` gives the gauge's value, undefined = no sample.
    const run = (minute: (i: number) => number | undefined) => evaluateAlarm(def, indexRows(Array.from({ length: 30 }, (_, i) => {
      const v = minute(i)
      return { t: now - (30 - i) * MINUTE_MS, v: { 'log.warn': 0, ...(v === undefined ? {} : { [key]: v }) } }
    })), key, now)
    expect(run(() => 1).state).toBe('ALARM')
    // A restart in the last period, its minutes all dials with no count yet: not a recovery.
    expect(run((i) => (i >= 20 ? undefined : 1)).state).not.toBe('OK')
    // A real 0 at a period's end (connected) is.
    expect(run((i) => (i >= 20 ? 0 : 1)).state).toBe('OK')
  })

  it('a laptop kept always on sleeps through Power Nap links without ringing, and rings once it really stopped', async () => {
    // A MacBook kept always on still sleeps with its lid closed on AC; that must not open a fix task.
    const { mayBeAsleep, wokeFromSleep, watchStart, SLEEP_CYCLE_MS, FIRST_NAP_MS } = await import('../../../src/core/hosts/host-down-gauge.js')
    const MIN = 60_000
    const t0 = Date.UTC(2026, 0, 1, 0, 0)
    // Synthetic Power Nap links, in minutes after the lid closed (start, end): 10 minutes every 40, then one longer gap.
    const night: Array<[number, number]> = [[40, 50], [80, 90], [120, 130], [160, 170], [200, 210], [260, 270]]
    /** The longest run of minutes the gauge reads down. `slept` says what the ledger read at each link. */
    const replay = (minutes: number, links: Array<[number, number]>, slept: boolean, watchedSince: number | null = null) => {
      let lastUpAt = t0
      let woke = false
      let run = 0
      let longest = 0
      for (let m = 0; m <= minutes; m++) {
        const now = t0 + m * MIN
        if (links.some(([x, y]) => m >= x && m <= y)) { lastUpAt = now; woke = slept; run = 0; continue }
        const facts = { kind: 'laptop', alwaysOn: true, lastUpAt, wokeFromSleep: woke, watchedSince }
        run = mayBeAsleep({ kind: 'unreachable' }, facts, now) ? 0 : run + 1
        longest = Math.max(longest, run)
      }
      return longest
    }
    // The alarm rings after 30 minutes down: that night never reaches it.
    expect(replay(300, night, true)).toBe(0)
    // A machine that stopped with the lid open (no link after) rings once the first-nap wait passed.
    expect(replay(FIRST_NAP_MS / MIN + 45, [], false)).toBeGreaterThanOrEqual(30)
    // One asleep whose Power Nap stopped linking rings once a sleep cycle passed.
    expect(replay(53 + SLEEP_CYCLE_MS / MIN + 45, [[42, 53]], true)).toBeGreaterThanOrEqual(30)
    // Awake with a lost link (ledger: unlinked) is never given the long wait.
    expect(replay(12 + FIRST_NAP_MS / MIN + 45, [[10, 12]], false)).toBeGreaterThanOrEqual(30)
    // This server's own sleep is not the host's silence: after it wakes, the wait starts again.
    expect(mayBeAsleep({ kind: 'timeout' }, { kind: 'laptop', alwaysOn: true, lastUpAt: t0, wokeFromSleep: true, watchedSince: t0 + 300 * MIN }, t0 + 310 * MIN)).toBe(true)
    // A clock that jumped, or no last link known at all, never hides it.
    expect(mayBeAsleep({ kind: 'timeout' }, { kind: 'laptop', alwaysOn: true, lastUpAt: t0 + 3600 * MIN }, t0)).toBe(false)
    expect(mayBeAsleep({ kind: 'timeout' }, { kind: 'laptop', alwaysOn: true, lastUpAt: null }, t0)).toBe(false)
    // The ledger's words, as the fleet stores them (newest outage first), read at the link's start.
    const at = t0 + 260 * MIN
    const up = t0 + 268 * MIN
    expect(wokeFromSleep([{ kind: 'down', to: at - 1 * MIN, minutes: 8 }, { kind: 'down', to: at - 20 * MIN, minutes: 15 }], at, up)).toBe(true)
    // The minutes of the link coming up after the wake do not hide the sleep before them.
    expect(wokeFromSleep([{ kind: 'unlinked', to: at, minutes: 2 }, { kind: 'down', to: at - 2 * MIN, minutes: 14 }], at, up)).toBe(true)
    // Awake with its link lost for long, or a sleep long before, is no sleep now.
    expect(wokeFromSleep([{ kind: 'unlinked', to: at - 1 * MIN, minutes: 40 }, { kind: 'down', to: at - 45 * MIN }], at, up)).toBe(false)
    expect(wokeFromSleep([{ kind: 'down', to: at - 90 * MIN, minutes: 15 }], at, up)).toBe(false)
    expect(wokeFromSleep(undefined, at, up)).toBe(false)
    // A reading from this morning's wake says nothing of a link lost this afternoon while awake.
    expect(wokeFromSleep([{ kind: 'down', to: at - 1 * MIN, minutes: 8 }], at, at + 7 * 60 * MIN)).toBe(false)
    // This server's own watch: a long pause between sweeps (it slept), a boot minutes ago (it was
    // off), and a deploy restart on a machine up for days (nothing changes).
    expect(watchStart(null, t0, t0 + 240 * MIN, t0 - 9000 * MIN)).toBe(t0 + 240 * MIN)
    expect(watchStart(null, t0, t0 + 1 * MIN, t0 - 9000 * MIN)).toBe(null)
    expect(watchStart(null, null, t0, t0 - 3 * MIN)).toBe(t0 - 3 * MIN)
    expect(watchStart(null, null, t0, t0 - 9000 * MIN)).toBe(null)
  })

  it('every kind of machine is sorted into one that sleeps or one that does not', async () => {
    // A new profile kind (a desktop, say) must say whether it sleeps; the Record type and this test both ask.
    const { MACHINE_SLEEPS } = await import('../../../src/core/hosts/host-down-gauge.js')
    const src = readFileSync(join(process.cwd(), 'src/core/hosts/host-profile.ts'), 'utf8')
    const decl = /export type HostKind =([^;]+);/.exec(src)
    expect(decl, 'HostKind is declared in src/core/hosts/host-profile.ts').not.toBeNull()
    const kinds = [...decl![1].matchAll(/'([a-z-]+)'/g)].map((m) => m[1]).sort()
    expect(kinds.length).toBeGreaterThan(3)
    expect(Object.keys(MACHINE_SLEEPS).sort()).toEqual(kinds)
    expect(Object.entries(MACHINE_SLEEPS).filter(([, v]) => v).map(([k]) => k)).toEqual(['laptop'])
  })

  it('its alarm dials the host again, then opens one fix task per host', () => {
    const def = builtinAlarm('host.down')!
    expect(def.metric).toBe('host.down{host=*}')
    expect(def.action).toMatchObject({ autoFix: 'host-reconnect', then: 'fix-task' })
  })
})
