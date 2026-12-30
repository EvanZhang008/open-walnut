/**
 * The `push-targets` copy kind on the Mac's side (src/core/replication/kinds/push-targets.ts), and
 * the rule that only the companion keeps it (gate.ts COMPANION_ONLY_KINDS). The companion's side,
 * the copy at 0600, revokes and the reader, is on a real server in
 * tests/web/routes/companion-push-cloud.test.ts.
 *
 * Pinned:
 *   - rows only while the Mac's experiment `companion_owns_asks` is on ("every experiment on" does
 *     not count), read from the Mac's own config.yaml;
 *   - APNs rows only: an Expo token never enters the copy, whatever its label says, and the
 *     follower refuses one;
 *   - each phone row only what a sender reads: never claims, the work card, active_at, the mode,
 *     the letter types or a new field;
 *   - the Mac's live quiet holds ride as quiet rows, never with their reason;
 *   - the key names the origin, the device and a hash of the token, never the token;
 *   - the companion uses its copy only while it keeps a copy of the Mac's settings, the Mac's switch
 *     reads on there, and the copy is not stale against that settings copy (copyInUse), and says
 *     which of these it is not;
 *   - a round serves the push rows before the settings, so a round cut short between the two leaves
 *     the settings the older copy;
 *   - each schema version's row fields are pinned: a field added or dropped needs a new version;
 *   - a config write and a quiet change wake the kind's round;
 *   - a host replica never keeps it and a host target is never sent it; every companion-only kind
 *     is a companion kind and a registered copy kind (ratchet for the next one).
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import yaml from 'js-yaml'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-push-targets-kind'))

import { CONFIG_FILE, WALNUT_HOME } from '../../src/constants.js'
import { PHONE_FIELDS, PUSH_TARGETS_KIND, PUSH_TARGETS_SCHEMA_VERSION, PUSH_TARGETS_STALE_MS, QUIET_FIELDS, QUIET_SCOPE_FIELDS, copyInUse, isPushCopyRow, pushTargetKey, pushTargetRowsOf, type PushTargetRow } from '../../src/core/replication/kinds/push-targets.js'
import { clearQuiet, setQuiet, stopQuiet } from '../../src/core/quiet/quiet-state.js'
import { COMPANION_COPY_KINDS, COMPANION_ONLY_KINDS, keepsCopies } from '../../src/core/replication/kinds/gate.js'
import { keepsCopiesTarget, syncCopyKinds, type CopyKind, type CopyTarget } from '../../src/core/replication/kinds/copy-kind.js'
import { copyKinds } from '../../src/core/replication/kinds/index.js'
import { sha12 } from '../../src/core/replication/kind.js'
import { _resetServerRoleForTesting } from '../../src/core/server-role.js'
import { updateConfig } from '../../src/core/config-manager.js'
import { startCopyHarness } from '../helpers/copy-kind-harness.js'

const A = 'a1'.repeat(32)
const B = 'b2'.repeat(32)
const ROWS = [
  { token: A, platform: 'ios', kind: 'apns', environment: 'sandbox', key_name: 'my-phone', origin: 'relay', registered_at: '2026-12-01T10:00:00.000Z', mode: 'when-inactive', letter_types: ['action_required'], claims: ['c-1'], work_card: { token: 'c3'.repeat(32), activity_id: 'act', registered_at: 'x' }, active_at: 5, some_new_field: 'x' },
  { token: B, platform: 'ios', key_name: 'Acme iPad', registered_at: '2026-12-01T11:00:00.000Z' },
  // The same row twice (a hand edit): one row in the copy.
  { token: B, platform: 'ios', key_name: 'Acme iPad', registered_at: '2026-12-02T11:00:00.000Z' },
  { platform: 'ios', key_name: 'no-token' },
  // The retired Expo app's row, and one whose label says APNs: neither may reach the companion.
  { token: 'ExponentPushToken[made-up-1]', platform: 'ios', kind: 'expo', key_name: 'old-app', registered_at: '2026-01-01T00:00:00.000Z' },
  { token: 'ExponentPushToken[made-up-2]', platform: 'ios', kind: 'apns', key_name: 'old-app-2', registered_at: '2026-01-01T00:00:00.000Z' },
]

afterEach(async () => {
  stopQuiet()
  delete process.env.WALNUT_ROLE
  _resetServerRoleForTesting()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('the Mac\'s rows', () => {
  it('none while the experiment is off, nor with every experiment on', () => {
    expect(pushTargetRowsOf({ push_tokens: ROWS })).toEqual([])
    expect(pushTargetRowsOf({ push_tokens: ROWS, experimental: { every_experiment: true } })).toEqual([])
    expect(pushTargetRowsOf({ push_tokens: ROWS, experimental: { companion_owns_asks: false } })).toEqual([])
  })

  it('with it on: APNs rows only, only what a sender reads, one row per key, keyed without the token', () => {
    const rows = pushTargetRowsOf({ push_tokens: ROWS, experimental: { companion_owns_asks: true } }) as PushTargetRow[]
    expect(rows).toEqual([
      { token: A, platform: 'ios', key_name: 'my-phone', origin: 'relay', registered_at: '2026-12-01T10:00:00.000Z', environment: 'sandbox' },
      { token: B, platform: 'ios', key_name: 'Acme iPad', origin: 'local', registered_at: '2026-12-01T11:00:00.000Z' },
    ])
    expect(JSON.stringify(rows)).not.toContain('ExponentPushToken')
    for (const r of rows) {
      expect(Object.keys(r).every((k) => (PHONE_FIELDS as readonly string[]).includes(k))).toBe(true)
      const key = pushTargetKey(r)
      expect(key).not.toContain(r.token)
      expect(key).toBe(`${r.origin}:${r.key_name}:${sha12(r.token)}`)
      expect(PUSH_TARGETS_KIND.key(r)).toBe(key)
    }
  })

  it('the Mac\'s live quiet holds ride as quiet rows: who, since, until, permissions, scope; never the reason', () => {
    const holds = [
      { source: 'user', since: 1_000, reason: 'Deep work on the paper-boat plan', allowPermissions: false },
      { source: 'plugin:focus', since: 2_000, until: 9_000, scope: { tasks: ['t-acme-1'] } },
    ]
    const rows = pushTargetRowsOf({ push_tokens: [], experimental: { companion_owns_asks: true } }, holds)
    expect(rows).toEqual([
      { quiet: { source: 'user', since: 1_000, allowPermissions: false } },
      { quiet: { source: 'plugin:focus', since: 2_000, until: 9_000, allowPermissions: true, scope: { tasks: ['t-acme-1'] } } },
    ])
    expect(rows.map((r) => PUSH_TARGETS_KIND.key(r))).toEqual(['quiet:user', 'quiet:plugin:focus'])
    expect(JSON.stringify(rows)).not.toContain('paper-boat plan')
    expect(pushTargetRowsOf({ push_tokens: [] }, holds), 'switch off: no quiet rows either').toEqual([])
  })

  it('a hold that follows a macOS Focus rides with the end the Mac\'s push gate gives it: 12 hours from when the Focus began', () => {
    // A Focus can stay on with no end of its own. With no end on the copy, the companion would hold
    // the phone's pushes for it the whole time the Mac sleeps.
    const began = 1_800_000_000_000
    const rows = pushTargetRowsOf({ push_tokens: [], experimental: { companion_owns_asks: true } }, [
      { source: 'plugin:walnut-rhythm', since: began + 5, outsideSince: began, reason: 'macOS Focus: Do Not Disturb' },
    ])
    expect(rows).toEqual([{ quiet: { source: 'plugin:walnut-rhythm', since: began + 5, until: began + 12 * 60 * 60_000, allowPermissions: true } }])
  })

  it('the follower takes only the two row shapes: never an Expo token, a mode or a hold\'s reason', () => {
    const phone = { token: A, platform: 'ios', key_name: 'my-phone', origin: 'relay', registered_at: 'x' }
    expect(isPushCopyRow(phone)).toBe(true)
    expect(isPushCopyRow({ ...phone, token: 'ExponentPushToken[made-up-1]' })).toBe(false)
    expect(isPushCopyRow({ ...phone, kind: 'expo' })).toBe(false)
    expect(isPushCopyRow({ ...phone, mode: 'always' })).toBe(false)
    expect(isPushCopyRow({ quiet: { source: 'user', since: 1, allowPermissions: true } })).toBe(true)
    expect(isPushCopyRow({ quiet: { source: 'user', since: 1, allowPermissions: true, reason: 'x' } })).toBe(false)
    expect(isPushCopyRow({ quiet: { source: 'user', since: 1, allowPermissions: true }, token: A })).toBe(false)
  })

  it('the kind reads the Mac\'s own config.yaml, and a config write wakes its round', async () => {
    await fs.mkdir(WALNUT_HOME, { recursive: true })
    await fs.writeFile(CONFIG_FILE, yaml.dump({ version: 1, push_tokens: ROWS.slice(0, 2) }))
    expect(await PUSH_TARGETS_KIND.rows()).toEqual([])
    await fs.writeFile(CONFIG_FILE, yaml.dump({ version: 1, push_tokens: ROWS.slice(0, 2), experimental: { companion_owns_asks: true } }))
    expect((await PUSH_TARGETS_KIND.rows()).map((r) => r.key_name)).toEqual(['my-phone', 'Acme iPad'])
    const soon = vi.fn()
    const stop = PUSH_TARGETS_KIND.watch(soon)
    try {
      await vi.waitFor(async () => {
        await updateConfig({ experimental: { companion_owns_asks: false } } as never)
        expect(soon).toHaveBeenCalled()
      })
    } finally {
      stop()
    }
  })
})

describe('the companion uses its copy only while it is the Mac\'s word now', () => {
  const on = { companion_owns_asks: true }
  const use = (o: { hasCopy?: boolean; hasSettings?: boolean; macExperimental?: unknown; copyAt?: number; configAt?: number }) =>
    copyInUse({ hasCopy: true, hasSettings: true, macExperimental: on, copyAt: 5, configAt: 5, ...o })

  it('none without a copy; none without a copy of the Mac\'s settings; none while its switch reads off there', () => {
    expect(use({ hasCopy: false })).toBe('none')
    expect(use({ copyAt: 0 })).toBe('none')
    // The person turned the companion's "Settings and speech vocabulary" copy off: the switch cannot be read.
    expect(use({ hasSettings: false, macExperimental: undefined })).toBe('no_settings')
    expect(use({ macExperimental: undefined })).toBe('switch_off')
    expect(use({ macExperimental: { companion_owns_asks: false } })).toBe('switch_off')
    expect(use({ macExperimental: { every_experiment: true } })).toBe('switch_off')
  })

  it('stale once the Mac\'s settings arrive long after this copy last did; both frozen (the Mac away) is fine', () => {
    const t = 1_000_000_000
    expect(use({ copyAt: t, configAt: t + PUSH_TARGETS_STALE_MS })).toBe('in_use')
    expect(use({ copyAt: t, configAt: t + PUSH_TARGETS_STALE_MS + 1 })).toBe('stale')
    expect(use({ copyAt: t, configAt: t - 60_000 }), 'heard in another order').toBe('in_use')
    expect(PUSH_TARGETS_STALE_MS).toBe(15 * 60_000)
  })

  it('a round serves the push rows before the Mac\'s settings: cut short between them, the settings are the older copy', () => {
    const order = copyKinds().map((k) => k.kind)
    expect(order.indexOf('push-targets')).toBeGreaterThanOrEqual(0)
    expect(order.indexOf('push-targets')).toBeLessThan(order.indexOf('config'))
  })

  it('a quiet change on the Mac wakes the kind\'s round', async () => {
    await fs.mkdir(WALNUT_HOME, { recursive: true })
    const soon = vi.fn()
    const stop = PUSH_TARGETS_KIND.watch(soon)
    try {
      await vi.waitFor(async () => {
        await setQuiet({ source: 'user', allowPermissions: false })
        await clearQuiet('user')
        expect(soon).toHaveBeenCalled()
      })
    } finally {
      stop()
    }
  })
})

describe('the row fields are tied to the schema version', () => {
  /**
   * The fields each version's rows carry. A field added to or dropped from PHONE_FIELDS, QUIET_FIELDS
   * or QUIET_SCOPE_FIELDS moves PUSH_TARGETS_SCHEMA_VERSION and adds a line here; a line once written
   * never changes. With the same version an older companion refuses the new rows but keeps hearing
   * the kind, so it still reads its old copy (a revoked phone included) as in use; with a newer one it
   * answers schema_newer, stops hearing the kind, and soon reads the copy as stale.
   */
  const FIELDS_BY_VERSION: Record<number, { phone: string[]; quiet: string[]; scope: string[] }> = {
    1: {
      phone: ['token', 'platform', 'key_name', 'origin', 'registered_at', 'environment'],
      quiet: ['source', 'since', 'until', 'allowPermissions', 'scope'],
      scope: ['projects', 'tasks'],
    },
  }

  it('this version\'s fields are the ones pinned for it', () => {
    expect(FIELDS_BY_VERSION[PUSH_TARGETS_SCHEMA_VERSION], `version ${PUSH_TARGETS_SCHEMA_VERSION} needs its line here`).toBeDefined()
    expect({ phone: [...PHONE_FIELDS], quiet: [...QUIET_FIELDS], scope: [...QUIET_SCOPE_FIELDS] }, 'a field changed: move PUSH_TARGETS_SCHEMA_VERSION and add its line')
      .toEqual(FIELDS_BY_VERSION[PUSH_TARGETS_SCHEMA_VERSION])
    // One line per version, none skipped.
    expect(Object.keys(FIELDS_BY_VERSION).map(Number)).toEqual(Array.from({ length: PUSH_TARGETS_SCHEMA_VERSION }, (_, i) => i + 1))
  })

  it('the follower refuses a row with a field its version does not pin', () => {
    const phone = { token: A, platform: 'ios', key_name: 'my-phone', origin: 'relay', registered_at: '2026-12-01T10:00:00.000Z' }
    expect(isPushCopyRow(phone)).toBe(true)
    expect(isPushCopyRow({ ...phone, added_later: 1 })).toBe(false)
    const quiet = { quiet: { source: 'user', since: 1, allowPermissions: true, scope: { tasks: ['t-1'] } } }
    expect(isPushCopyRow(quiet)).toBe(true)
    expect(isPushCopyRow({ quiet: { ...quiet.quiet, reason: 'focus' } })).toBe(false)
    expect(isPushCopyRow({ quiet: { ...quiet.quiet, scope: { tasks: ['t-1'], spaces: ['s'] } } })).toBe(false)
  })
})

describe('only the companion keeps it', () => {
  const host = (id = 'host:devbox'): CopyTarget => ({ id, kind: 'host', label: 'devbox', available: async () => true, program: () => 'replica', post: async () => ({ ok: false, outcome: 'failed', error: 'unused' }) })
  const cloud: CopyTarget = { id: 'companion', kind: 'companion', label: 'Cloud companion', available: async () => true, post: async () => ({ ok: false, outcome: 'failed', error: 'unused' }) }

  it('every companion-only kind is a companion kind and a copy kind; a host target never takes one', () => {
    expect([...COMPANION_ONLY_KINDS]).toContain('push-targets')
    const registered = new Set(copyKinds().map((k) => k.kind))
    for (const kind of COMPANION_ONLY_KINDS) {
      expect(COMPANION_COPY_KINDS.has(kind), kind).toBe(true)
      expect(registered.has(kind), kind).toBe(true)
      expect(keepsCopiesTarget(host(), kind), kind).toBe(false)
      expect(keepsCopiesTarget(cloud, kind), kind).toBe(true)
    }
    // Every other kind still goes to a host replica.
    for (const k of copyKinds()) if (!COMPANION_ONLY_KINDS.has(k.kind)) expect(keepsCopiesTarget(host(), k.kind), k.kind).toBe(true)
  })

  it('a round over a host replica sends it no step of a companion-only kind', async () => {
    const harness = await startCopyHarness()
    try {
      const kinds: CopyKind<any>[] = copyKinds().filter((k) => k.kind === 'push-targets' || k.kind === 'stt-vocab')
        .map((k) => ({ ...k, watch: () => () => {}, rows: async () => (k.kind === 'push-targets' ? pushTargetRowsOf({ push_tokens: ROWS, experimental: { companion_owns_asks: true } }) : []) }))
      const results = await syncCopyKinds(kinds, { targets: () => [harness.target] })
      expect(results.map((r) => r.kind)).toEqual(['stt-vocab'])
      expect(harness.calls.some((c) => c.kind === 'push-targets')).toBe(false)
      for (const c of harness.calls) expect(c.text).not.toContain(A)
    } finally {
      await harness.close()
    }
  })

  it('a host replica program keeps every kind but the companion-only ones', () => {
    process.env.WALNUT_ROLE = 'replica'
    _resetServerRoleForTesting()
    expect(keepsCopies('config')).toBe(true)
    expect(keepsCopies('push-targets')).toBe(false)
    expect(keepsCopies()).toBe(true)
  })
})
