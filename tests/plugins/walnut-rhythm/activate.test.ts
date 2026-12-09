/**
 * Rhythm's real `activate()` against the published fake host (createFakeWalnut): the
 * ops it declares, the events it listens to, the quiet hold it takes, and the replica
 * refusal. macOS mirroring and shortcuts are OFF here, so no file under ~/Library is
 * read and no process is started even when this runs on a Mac.
 */
import { describe, expect, it } from 'vitest'
import { createFakeWalnut } from '../../../packages/plugin-api/src/testing.js'
import { activate, deactivate } from '../../../plugin-store/walnut-rhythm/src/server'

const SAFE_CONFIG = { mirror_macos_focus: false, macos_focus_shortcuts: false }

function op(fake: ReturnType<typeof createFakeWalnut>, name: string) {
  const found = fake.registeredOps.find((definition) => definition.name === name)
  if (!found) throw new Error(`op ${name} was not registered`)
  return (args: Record<string, unknown> = {}) => found.handler(args, { call: async () => undefined })
}

describe('activate', () => {
  it('declares the seventeen ops with the intended reach', async () => {
    const fake = createFakeWalnut({ pluginId: 'walnut-rhythm', config: SAFE_CONFIG })
    await activate(fake.api)
    try {
      const reach = Object.fromEntries(fake.registeredOps.map((definition) => [definition.name, `${definition.readonly ? 'read' : 'write'}:${definition.remote}`]))
      expect(reach).toEqual({
        status: 'read:allow',
        focus_start: 'write:allow',
        focus_stop: 'write:allow',
        focus_rest: 'write:allow',
        focus_extend: 'write:allow',
        focus_dnd: 'write:allow',
        dnd_setting: 'write:allow',
        break_skip: 'write:allow',
        music_tracks: 'read:allow',
        focus_music: 'write:allow',
        focus_music_pause: 'write:allow',
        focus_goal: 'write:allow',
        music_star: 'write:allow',
        spotify_preview: 'write:allow',
        spotify_playlist_add: 'write:allow',
        spotify_playlist_remove: 'write:allow',
        music_folder_open: 'write:deny',
        macos_shortcuts_install: 'write:deny',
        macos_privacy_open: 'write:deny',
      })
    } finally {
      await deactivate()
    }
  })

  it('a test copy never changes the Mac: Do Not Disturb stays off even with the setting on, unless the test asks', async () => {
    const realPlatform = Object.getOwnPropertyDescriptor(process, 'platform')!
    Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true })
    const config = { mirror_macos_focus: false, macos_focus_shortcuts: true }
    try {
      const fake = createFakeWalnut({ pluginId: 'walnut-rhythm', config })
      await activate(fake.api)
      try {
        const state = (await op(fake, 'status')({})) as { dnd: { available: boolean } }
        expect(state.dnd.available).toBe(false)
        await expect(op(fake, 'focus_dnd')({ on: false })).rejects.toThrow()
      } finally {
        await deactivate()
      }
      // On purpose: the same activate drives the Mac.
      process.env.WALNUT_RHYTHM_REAL_MAC = '1'
      const real = createFakeWalnut({ pluginId: 'walnut-rhythm', config })
      await activate(real.api)
      try {
        const state = (await op(real, 'status')({})) as { dnd: { available: boolean } }
        expect(state.dnd.available).toBe(true)
      } finally {
        await deactivate()
      }
    } finally {
      delete process.env.WALNUT_RHYTHM_REAL_MAC
      Object.defineProperty(process, 'platform', realPlatform)
    }
  })

  it('runs a focus block end to end through the fake host: quiet hold, state event, stop', async () => {
    const fake = createFakeWalnut({ pluginId: 'walnut-rhythm', config: SAFE_CONFIG })
    await activate(fake.api)
    try {
      const started = await op(fake, 'focus_start')({ minutes: 25 }) as { message: string; state: { focus: { phase: string } } }
      expect(started.message).toBe('Focus block started: 25 min, then a 5 min break.')
      expect(started.state.focus.phase).toBe('focus')
      const quiet = await fake.api.notifications.quiet.get()
      expect(quiet.active).toBe(true)
      expect(quiet.holds).toEqual([expect.objectContaining({ source: 'plugin:walnut-rhythm', reason: 'Focus block' })])
      expect(fake.emitted.some((event) => event.name === 'state')).toBe(true)
      // The rail's ring, published through the real host seam.
      expect(fake.statusItems.get('rhythm')).toMatchObject({
        title: 'Focus · {remaining} left', tone: 'accent', timer: { mode: 'drain' },
        actions: [{ label: 'Rest now', op: 'focus_rest' }, { label: '+5 min', op: 'focus_extend' }, { label: 'Stop block', op: 'focus_stop' }],
      })

      await expect(op(fake, 'focus_start')({})).rejects.toThrow(/already running/)
      const stopped = await op(fake, 'focus_stop')() as { message: string }
      expect(stopped.message).toBe('Focus block stopped after 0 min. Rhythm is off.')
      expect((await fake.api.notifications.quiet.get()).active).toBe(false)
      // Off again: the ring says so and offers one Start.
      expect(fake.statusItems.get('rhythm')).toMatchObject({ title: 'Rhythm is off', glyph: 'pause' })
    } finally {
      await deactivate()
    }
  })

  it('a test run changes nothing: every write op refuses, the person\'s own block and quiet stay, reads answer', async () => {
    // 2026-11-02: a test browser on the person's Walnut started a block, which held quiet (the
    // phone too) and turned the Mac's Do Not Disturb on. The ops are read from what Rhythm
    // registers, so a new write op is covered without naming it here.
    let run: string | undefined
    const fake = createFakeWalnut({ pluginId: 'walnut-rhythm', config: SAFE_CONFIG, overrides: { testRun: () => run } })
    await activate(fake.api)
    try {
      await op(fake, 'focus_start')({ minutes: 25 })
      const before = JSON.stringify((await op(fake, 'status')()) as object)
      const quietBefore = await fake.api.notifications.quiet.get()
      expect(quietBefore.active).toBe(true)
      const emitted = fake.emitted.length
      const notices = fake.notices.length

      run = 'webdriver-spec'
      const writes = fake.registeredOps.filter((definition) => !definition.readonly)
      expect(writes.length).toBeGreaterThan(10)
      for (const definition of writes) {
        await expect(op(fake, definition.name)({ minutes: 5, on: true }), definition.name).rejects.toThrow(/test run \(webdriver-spec\)/)
      }
      // A refused write announces nothing (a read below may publish the state it reads).
      expect(fake.emitted.length).toBe(emitted)
      expect(fake.notices.length).toBe(notices)
      for (const definition of fake.registeredOps.filter((one) => one.readonly)) {
        await expect(op(fake, definition.name)({ refresh: true }), definition.name).resolves.toBeDefined()
      }

      run = undefined
      // What moves with the clock (now, the time left, when a check last ran) is left out;
      // everything else is as the person left it.
      const settled = (value: unknown) => JSON.parse(JSON.stringify(value), (key, v) => (['now', 'remainingMs', 'checkedAt'].includes(key) ? undefined : v))
      expect(settled(await op(fake, 'status')())).toEqual(settled(JSON.parse(before)))
      expect((await fake.api.notifications.quiet.get()).holds).toEqual(quietBefore.holds)
      expect(((await op(fake, 'focus_stop')()) as { message: string }).message).toMatch(/stopped/)
    } finally {
      await deactivate()
    }
  })

  it('on a cloud replica it answers status and refuses every action', async () => {
    const fake = createFakeWalnut({ pluginId: 'walnut-rhythm', config: SAFE_CONFIG, overrides: { replica: true } })
    await activate(fake.api)
    expect(await op(fake, 'status')()).toEqual({ version: 1, replica: true })
    await expect(op(fake, 'focus_start')({})).rejects.toThrow(/primary Walnut/)
    await expect(op(fake, 'focus_start')({})).rejects.toMatchObject({ status: 501, code: 'replica' })
    expect(fake.notices).toEqual([])
  })

  it('what an op refuses carries its status and code: a bad argument a 400, a state a 409 (never a bare error)', async () => {
    // 2026-12-09: a bare Error reads `internal` everywhere and real use counts it as Rhythm's own fault.
    const fake = createFakeWalnut({ pluginId: 'walnut-rhythm', config: SAFE_CONFIG })
    await activate(fake.api)
    try {
      await expect(op(fake, 'focus_music_pause')({ paused: 'yes' })).rejects.toMatchObject({ status: 400, code: 'bad_input' })
      await expect(op(fake, 'focus_goal')({ goal: 7 })).rejects.toMatchObject({ status: 400, code: 'bad_input' })
      await expect(op(fake, 'focus_music_pause')({ paused: true })).rejects.toMatchObject({ status: 409, code: 'no_focus_block' })
      await op(fake, 'focus_start')({})
      await expect(op(fake, 'focus_start')({})).rejects.toMatchObject({ status: 409, code: 'focus_running', message: expect.stringMatching(/already running/) })
      await op(fake, 'focus_stop')()
    } finally {
      await deactivate()
    }
  })
})

describe('the Focus mirror reads through walnut.macos', () => {
  const ASSERTIONS = JSON.stringify({
    data: [{ storeAssertionRecords: [{ assertionStartDateTimestamp: 1, assertionDetails: { assertionDetailsModeIdentifier: 'com.apple.donotdisturb.mode.default' } }] }],
  })

  /** Activate on a pretend Mac whose protected reads are faked: nothing under the real
   *  ~/Library is read, and no `status` refresh runs (that would list real Shortcuts). */
  async function withMirror(refuse: boolean, body: (fake: ReturnType<typeof createFakeWalnut>) => Promise<void>) {
    const realPlatform = Object.getOwnPropertyDescriptor(process, 'platform')!
    Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true })
    const fake = createFakeWalnut({
      pluginId: 'walnut-rhythm',
      config: { ...SAFE_CONFIG, mirror_macos_focus: true },
      readProtectedFile: (file) => {
        if (refuse) throw Object.assign(new Error('refused'), { code: 'EPERM' })
        if (file.endsWith('Assertions.json')) return ASSERTIONS
        throw Object.assign(new Error('missing'), { code: 'ENOENT' })
      },
      fullDiskAccessTarget: '/Applications/Walnut.app',
    })
    try {
      await activate(fake.api)
      await body(fake)
    } finally {
      await deactivate()
      Object.defineProperty(process, 'platform', realPlatform)
    }
    // The plugin stopped, so Settings no longer lists its reason.
    expect(fake.fullDiskAccessUses).toEqual([])
  }

  it('declares why and reads the Focus files through Walnut', async () => {
    await withMirror(false, async (fake) => {
      expect(fake.fullDiskAccessUses).toEqual([{
        reason: "mirror your Mac's Focus into Walnut's quiet mode",
        probe: expect.stringMatching(/\/Library\/DoNotDisturb\/DB\/Assertions\.json$/),
      }])
      expect(fake.protectedReads[0]).toMatch(/\/Library\/DoNotDisturb\/DB\/Assertions\.json$/)
      const state = await op(fake, 'status')() as { macos: { mirror: { phase: string; focusName?: string } } }
      expect(state.macos.mirror).toMatchObject({ phase: 'active', focusName: 'Do Not Disturb' })
    })
  })

  it('a refused read names Walnut, not the server\'s node', async () => {
    await withMirror(true, async (fake) => {
      const state = await op(fake, 'status')() as { macos: { mirror: Record<string, unknown> } }
      expect(state.macos.mirror).toMatchObject({ phase: 'unavailable', needsAccess: true, grantTarget: '/Applications/Walnut.app' })
    })
  })
})
