/**
 * Quiet mode stops push (src/core/push-notification.ts + src/core/push/letter-push.ts).
 *
 *   - the generic sender (cron results, session results, triage) sends NOTHING
 *     while a quiet hold is live, and sends again the moment it clears. None of
 *     its events is a permission ask, so no hold lets any of them through.
 *   - a letter push is skipped with its per-letter summary saying why, an
 *     `action_required` letter too (since 2026-11-17: a focus block must not be
 *     interrupted by anything beyond the app itself); the end of quiet sends ONE push for what waited
 *     (src/core/push/quiet-hold.ts).
 *
 * Transport is stubbed (Expo at `fetch`, APNs at the module boundary), so nothing
 * leaves the process.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { createMockConstants } from '../helpers/mock-constants.js'

const clientCount = vi.hoisted(() => vi.fn(() => 0))
const getConfig = vi.hoisted(() => vi.fn())
const sendApns = vi.hoisted(() => vi.fn(async () => ({
  attempted: true, sent: 1, failed: 0, deadTokens: [] as string[],
})))

vi.mock('../../src/constants.js', () => createMockConstants('push-quiet-test'))
vi.mock('../../src/web/ws/handler.js', () => ({ clientCount }))
vi.mock('../../src/core/config-manager.js', () => ({ getConfig, updatePushTokens: vi.fn() }))
vi.mock('../../src/core/push/apns.js', () => ({ sendApns }))
// The inbox as the reminder after quiet reads it: l-second was read meanwhile, the others wait.
// The tasks a focus scope reads: a subtask under the focused task, and one elsewhere.
vi.mock('../../src/core/task-manager.js', () => ({
  scopeTaskLookup: async () => (id: string) => ({
    'task-focus': { id: 'task-focus', project: 'Personal' },
    'task-sub': { id: 'task-sub', project: 'Personal', parent_task_id: 'task-focus' },
    'task-other': { id: 'task-other', project: 'Acme' },
  } as Record<string, { id: string; project: string; parent_task_id?: string }>)[id],
}))
vi.mock('../../src/core/human-inbox/store.js', () => ({
  getLetter: async (id: string) => ({ id, read: id === 'l-second' }),
}))

import { WALNUT_HOME } from '../../src/constants.js'
import { bus, EventNames } from '../../src/core/event-bus.js'
import { initPushNotifications } from '../../src/core/push-notification.js'
import { pushLetter } from '../../src/core/push/letter-push.js'
import { clearQuiet, setQuiet, stopQuiet } from '../../src/core/quiet/quiet-state.js'
import { heldPushes, quietHoldsPushNow, resetQuietHold } from '../../src/core/push/quiet-hold.js'

let fetchMock: ReturnType<typeof vi.fn>

async function cronAndSettle(): Promise<void> {
  bus.emit(EventNames.CRON_NOTIFICATION, { jobName: 'Backup', text: 'done' } as never, ['push-notifications'], { source: 'test' })
  // The handler is fire-and-forget; give it a real window to (not) send.
  for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 10))
}

beforeEach(() => {
  // Memory AND disk: a hold persisted by the previous test would reload here.
  stopQuiet()
  resetQuietHold()
  fs.rmSync(path.join(WALNUT_HOME, 'quiet.json'), { force: true })
  fs.rmSync(path.join(WALNUT_HOME, 'local', 'quiet-held-push.json'), { force: true })
  bus.clear()
  sendApns.mockClear()
  clientCount.mockReturnValue(0)
  getConfig.mockResolvedValue({
    push_tokens: [
      { token: 'ExponentPushToken[test]', platform: 'ios', key_name: 'expo', registered_at: new Date().toISOString() },
      { token: 'a'.repeat(64), platform: 'ios', kind: 'apns', key_name: 'iPhone', registered_at: new Date().toISOString(), mode: 'always' },
    ],
  })
  fetchMock = vi.fn(async (_url: string, init?: { body?: string }) => {
    const messages = JSON.parse(init?.body ?? '[]') as unknown[]
    return { ok: true, json: async () => ({ data: messages.map(() => ({ status: 'ok' })) }) }
  })
  vi.stubGlobal('fetch', fetchMock)
  initPushNotifications()
})

afterEach(() => {
  bus.clear()
  vi.unstubAllGlobals()
  stopQuiet()
})

describe('generic push', () => {
  it('sends nothing while quiet, and sends again once the hold clears', async () => {
    await setQuiet({ source: 'user' })
    await cronAndSettle()
    expect(fetchMock).not.toHaveBeenCalled()
    expect(sendApns).not.toHaveBeenCalled()

    await clearQuiet('user')
    await cronAndSettle()
    // The one reminder for what waited, then the new one; each once per service (the Expo
    // row through Expo, the APNs row through Apple).
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(sendApns).toHaveBeenCalledTimes(2)
  })

  it('is not let through by allowPermissions (none of its events is an ask)', async () => {
    await setQuiet({ source: 'plugin:walnut-rhythm', allowPermissions: true })
    await cronAndSettle()
    expect(fetchMock).not.toHaveBeenCalled()
    expect(sendApns).not.toHaveBeenCalled()
  })
})

describe('letter push', () => {
  const letter = (type: string) => ({
    letterId: `l-${type}`, subject: 'Subject', type, textPreview: 'preview', kind: 'new' as const,
  })

  it('skips an informational letter while quiet, saying why', async () => {
    await setQuiet({ source: 'user' })
    const out = await pushLetter(letter('info'))
    expect(out).toMatchObject({ attempted: false, sent: 0, reason: 'quiet mode is on' })
    expect(sendApns).not.toHaveBeenCalled()
  })

  it('holds an action_required letter too, and the end of quiet sends one push for all that waited', async () => {
    await setQuiet({ source: 'plugin:walnut-rhythm', allowPermissions: true })
    const asked = await pushLetter(letter('action_required'))
    expect(asked).toMatchObject({ attempted: false, reason: 'quiet mode is on' })
    await pushLetter({ ...letter('info'), letterId: 'l-second', subject: 'Second' })
    await cronAndSettle()
    expect(sendApns).not.toHaveBeenCalled()
    expect(heldPushes().count).toBe(3)

    await clearQuiet('plugin:walnut-rhythm')
    for (let i = 0; i < 50 && sendApns.mock.calls.length === 0; i++) await new Promise((r) => setTimeout(r, 10))
    expect(sendApns).toHaveBeenCalledTimes(1)
    const payload = JSON.stringify((sendApns.mock.calls[0] as unknown as [unknown, unknown])[1])
    // The letter read meanwhile is not in it: what still waits is the decision and the receipt.
    expect(payload).toContain('2 things waited for you')
    expect(payload).not.toContain('Second')
    expect(heldPushes().count).toBe(0)
  })

  it('a hold that names a task lets that task and its subtasks through, and holds the rest', async () => {
    await setQuiet({ source: 'plugin:walnut-rhythm', scope: { tasks: ['task-focus'] } })
    expect(await pushLetter({ ...letter('info'), senderTaskId: 'task-sub' })).toMatchObject({ sent: 2 })
    expect(await pushLetter({ ...letter('info'), letterId: 'l-other', senderTaskId: 'task-other' }))
      .toMatchObject({ attempted: false, reason: 'quiet mode is on' })
    expect(await pushLetter({ ...letter('info'), letterId: 'l-none' })).toMatchObject({ reason: 'quiet mode is on' })
  })

  it('whether a push would be held is read without holding anything: what a sender tells an agent about where the person was asked', async () => {
    expect(await quietHoldsPushNow({ taskId: 'task-other' })).toBe(false)
    await setQuiet({ source: 'plugin:walnut-rhythm', scope: { tasks: ['task-focus'] } })
    // The same answer the push itself gets: the focused task and its subtask pass, the rest is held.
    expect(await quietHoldsPushNow({ taskId: 'task-sub' })).toBe(false)
    expect(await quietHoldsPushNow({ taskId: 'task-other' })).toBe(true)
    expect(await quietHoldsPushNow()).toBe(true)
    expect(heldPushes().count).toBe(0)
    await setQuiet({ source: 'user' })
    expect(await quietHoldsPushNow({ taskId: 'task-focus' })).toBe(true)
  })

  it('a second hold without a scope still holds the focused task', async () => {
    await setQuiet({ source: 'plugin:walnut-rhythm', scope: { tasks: ['task-focus'] } })
    await setQuiet({ source: 'user' })
    expect(await pushLetter({ ...letter('info'), senderTaskId: 'task-focus' })).toMatchObject({ reason: 'quiet mode is on' })
  })

  it('what quiet holds outlives a restart, and goes out once quiet is off', async () => {
    await setQuiet({ source: 'user' })
    await pushLetter(letter('action_required'))
    expect(sendApns).not.toHaveBeenCalled()
    // The restart: the process forgets, the files stay; the next server starts after quiet ended.
    resetQuietHold()
    await clearQuiet('user')
    stopQuiet()
    initPushNotifications()
    for (let i = 0; i < 50 && sendApns.mock.calls.length === 0; i++) await new Promise((r) => setTimeout(r, 10))
    expect(sendApns).toHaveBeenCalledTimes(1)
    expect(JSON.stringify((sendApns.mock.calls[0] as unknown as [unknown, unknown])[1])).toContain('Subject')
  })

  it('a server without the write permission holds a letter push, and sends one push once it may', async () => {
    const doors = await import('../../src/core/leader/switch/doors.js')
    let open = false
    doors.setOutwardDoorChecker(() => {
      if (!open) throw Object.assign(new Error('not the leader'), { name: 'PermitNotHeld' })
    }, () => open)
    try {
      const out = await pushLetter(letter('action_required'))
      expect(out).toMatchObject({ attempted: false, sent: 0, reason: expect.stringMatching(/not the leader now/) })
      expect(sendApns).not.toHaveBeenCalled()
      expect(fetchMock).not.toHaveBeenCalled()
      expect(heldPushes().count).toBe(1)

      open = true
      doors.notifyOutwardDoorsOpened()
      for (let i = 0; i < 50 && sendApns.mock.calls.length === 0; i++) await new Promise((r) => setTimeout(r, 10))
      expect(sendApns).toHaveBeenCalledTimes(1)
      const payload = JSON.stringify((sendApns.mock.calls[0] as unknown as [unknown, unknown])[1])
      expect(payload).toContain('Subject')
      expect(payload).toContain('could not notify you')
      expect(heldPushes().count).toBe(0)
      // Once: a second opening sends nothing more.
      doors.notifyOutwardDoorsOpened()
      await new Promise((r) => setTimeout(r, 30))
      expect(sendApns).toHaveBeenCalledTimes(1)
    } finally {
      doors.setOutwardDoorChecker(null)
    }
  })

  it('pushes normally when not quiet', async () => {
    const out = await pushLetter(letter('info'))
    expect(out.sent).toBeGreaterThan(0)
  })
})

describe('the one push that goes through quiet: the Mac about to stop on battery (THROUGH_QUIET)', () => {
  it('a battery notification goes out while quiet holds every other push, time-sensitive, and nothing is kept for after quiet', async () => {
    const { pushBatteryNotice } = await import('../../src/core/battery-alert.js')
    await setQuiet({ source: 'plugin:walnut-rhythm', allowPermissions: true })
    expect(await pushLetter({ letterId: 'l-action_required', subject: 'Subject', type: 'action_required', textPreview: 'preview', kind: 'new' })).toMatchObject({ reason: 'quiet mode is on' })
    const out = await pushBatteryNotice({ title: 'Mac battery at 14%: plug it in', body: 'b', opKey: 'mac-battery-low:x', level: 'low', letterId: 'lt-1' })
    expect(out.sent).toBeGreaterThan(0)
    expect(sendApns).toHaveBeenCalledTimes(1)
    const [, payload, opts] = sendApns.mock.calls[0] as unknown as [unknown, Record<string, unknown>, Record<string, unknown>]
    expect(JSON.stringify(payload)).toContain('Mac battery at 14%')
    expect((payload.aps as Record<string, unknown>)['interruption-level']).toBe('time-sensitive')
    expect(payload.letterId).toBe('lt-1')
    expect(opts).toMatchObject({ priority: 10, collapseId: 'mac-battery:mac-battery-low:x:low' })
    // Only the held letter waits for after quiet, never the battery notification.
    expect(heldPushes().items.map((i) => i.key)).toEqual(['letter:l-action_required'])
  })

  it('follows the phone\'s own settings: an app on screen now gets none; a server that may not send keeps nothing for later', async () => {
    const { pushBatteryNotice } = await import('../../src/core/battery-alert.js')
    await setQuiet({ source: 'user' })
    getConfig.mockResolvedValue({
      push_tokens: [{ token: 'c'.repeat(64), platform: 'ios', kind: 'apns', key_name: 'iPhone', registered_at: new Date().toISOString(), mode: 'when-inactive', active_at: Date.now() }],
    })
    expect(await pushBatteryNotice({ title: 't', body: 'b', opKey: 'k', level: 'low' })).toMatchObject({ sent: 0, settled: expect.stringMatching(/no device takes it/) })
    expect(sendApns).not.toHaveBeenCalled()

    getConfig.mockResolvedValue({ push_tokens: [{ token: 'd'.repeat(64), platform: 'ios', kind: 'apns', key_name: 'iPhone', registered_at: new Date().toISOString(), mode: 'always' }] })
    const doors = await import('../../src/core/leader/switch/doors.js')
    doors.setOutwardDoorChecker(() => { throw Object.assign(new Error('not the leader'), { name: 'PermitNotHeld' }) }, () => false)
    try {
      const out = await pushBatteryNotice({ title: 't', body: 'b', opKey: 'k', level: 'low' })
      // Tried again at the next check, never released hours later after the doors open.
      expect(out).toMatchObject({ sent: 0, failed: expect.stringMatching(/not the leader now/) })
      expect(heldPushes().count).toBe(0)
      expect(sendApns).not.toHaveBeenCalled()
    } finally {
      doors.setOutwardDoorChecker(null)
    }
  })

  it('the same gate without `through` holds it, and an unknown `through` name lets nothing through', async () => {
    const { holdPushForQuiet } = await import('../../src/core/push/quiet-hold.js')
    await setQuiet({ source: 'user' })
    expect(await holdPushForQuiet('t', { key: 'k1', title: 't' }, {}, { through: 'mac-battery' })).toBeNull()
    expect(await holdPushForQuiet('t', { key: 'k2', title: 't' })).toBe('quiet mode is on')
    expect(await holdPushForQuiet('t', { key: 'k3', title: 't' }, {}, { through: 'anything' as never })).toBe('quiet mode is on')
  })
})

describe('a hold that follows a state outside Walnut holds pushes for at most 12 hours (open-hold.ts)', () => {
  // 2026-12-17: the Mac's Do Not Disturb, turned on from Control Center on Dec 11 and left on,
  // was mirrored by Rhythm into a hold with no end, and the phone got no push for six days.
  const HOUR = 60 * 60_000
  const RHYTHM = 'plugin:walnut-rhythm'
  const DND = 'macOS Focus: Do Not Disturb'
  const letterOf = (id: string) => ({ letterId: id, subject: `Subject ${id}`, type: 'action_required', textPreview: 'p', kind: 'new' as const })
  const waitForPush = async (ms = 6000) => {
    for (let i = 0; i < ms / 10 && sendApns.mock.calls.length === 0; i++) await new Promise((r) => setTimeout(r, 10))
  }
  const firstPayload = () => JSON.stringify((sendApns.mock.calls[0] as unknown as [unknown, unknown])[1])

  it('a Focus on for over 12 hours lets pushes through; a younger one, a block, a focus space and the person\'s own toggle hold', async () => {
    await setQuiet({ source: RHYTHM, reason: DND, outsideSince: Date.now() - 13 * HOUR })
    expect(await pushLetter(letterOf('l-old'))).toMatchObject({ sent: 2 })
    expect(heldPushes().count).toBe(0)

    await setQuiet({ source: RHYTHM, reason: DND, outsideSince: Date.now() - 11 * HOUR })
    expect(await pushLetter(letterOf('l-young'))).toMatchObject({ reason: 'quiet mode is on' })
    await clearQuiet(RHYTHM)

    // A focus block started while that old Focus is on: Rhythm sends no outsideSince, so it holds.
    await setQuiet({ source: RHYTHM, reason: 'Focus block, macOS Focus: Do Not Disturb' })
    expect(await pushLetter(letterOf('l-block'))).toMatchObject({ reason: 'quiet mode is on' })
    await clearQuiet(RHYTHM)

    // Holds the person started in Walnut, with no end: they hold for as long as they last.
    for (const source of ['user', 'focus-space']) {
      await setQuiet({ source })
      expect(await quietHoldsPushNow(), source).toBe(true)
      await clearQuiet(source)
    }
    // An old outside Focus beside the person's own toggle: the toggle still holds.
    await setQuiet({ source: RHYTHM, reason: DND, outsideSince: Date.now() - 13 * HOUR })
    await setQuiet({ source: 'user' })
    expect(await pushLetter(letterOf('l-user'))).toMatchObject({ reason: 'quiet mode is on' })
  })

  it('at the 12 hours what waited goes out as one push that says why, and new pushes flow while the Mac stays quiet', async () => {
    await setQuiet({ source: RHYTHM, reason: DND, outsideSince: Date.now() - 12 * HOUR + 2500 })
    for (const id of ['l-a', 'l-b', 'l-c']) expect(await pushLetter(letterOf(id))).toMatchObject({ reason: 'quiet mode is on' })
    expect(sendApns).not.toHaveBeenCalled()
    await waitForPush()
    expect(sendApns).toHaveBeenCalledTimes(1)
    expect(firstPayload()).toContain('3 things waited for you')
    expect(firstPayload()).toContain(`${DND} has been on since`)
    expect(heldPushes().count).toBe(0)
    // The hold itself stays (this machine stays quiet); only the phone hears again.
    const { getQuiet } = await import('../../src/core/quiet/quiet-state.js')
    expect((await getQuiet()).active).toBe(true)
    expect(await pushLetter(letterOf('l-next'))).toMatchObject({ sent: 2 })
  })

  it('when the timer could not run (the Mac asleep), the next push sends what waited first', async () => {
    const lapseAt = Date.now() + 2500
    await setQuiet({ source: RHYTHM, reason: DND, outsideSince: lapseAt - 12 * HOUR })
    await pushLetter(letterOf('l-slept'))
    // The timer never runs (a Mac asleep: dropped here with the subscriptions), and the 12 hours pass.
    bus.clear()
    resetQuietHold()
    for (let i = 0; i < 400 && Date.now() <= lapseAt; i++) await new Promise((r) => setTimeout(r, 10))
    expect(sendApns).not.toHaveBeenCalled()
    expect(await pushLetter(letterOf('l-woke'))).toMatchObject({ sent: 2 })
    // What waited went out before the new push.
    expect(sendApns).toHaveBeenCalledTimes(2)
    const bodies = sendApns.mock.calls.map((c) => JSON.stringify((c as unknown as [unknown, unknown])[1]))
    expect(bodies.some((b) => b.includes('Subject l-slept') && b.includes('has been on since'))).toBe(true)
  })

  it('what the person\'s own toggle held after an old Focus lapsed goes out without the Focus words', async () => {
    await setQuiet({ source: RHYTHM, reason: DND, outsideSince: Date.now() - 13 * HOUR })
    await setQuiet({ source: 'user' })
    await pushLetter(letterOf('l-own'))
    await clearQuiet('user')
    await waitForPush()
    expect(sendApns).toHaveBeenCalledTimes(1)
    expect(firstPayload()).toContain('It waited while you were focusing')
    expect(firstPayload()).not.toContain('has been on since')
  })

  it('a push an older Walnut held, with the Focus over 12 hours old at the upgrade, goes out once and says why', async () => {
    fs.mkdirSync(path.join(WALNUT_HOME, 'local'), { recursive: true })
    fs.writeFileSync(path.join(WALNUT_HOME, 'local', 'quiet-held-push.json'), JSON.stringify({
      version: 1, count: 171, items: [{ key: 'letter:l-x', title: 'Old one' }, { key: 'thread:t-1', title: 'A thread' }],
    }))
    resetQuietHold()
    await setQuiet({ source: RHYTHM, reason: DND, outsideSince: Date.now() - 6 * 24 * HOUR })
    bus.clear()
    initPushNotifications()
    await waitForPush()
    expect(sendApns).toHaveBeenCalledTimes(1)
    expect(firstPayload()).toContain('171 things waited for you')
    expect(firstPayload()).toContain('has been on since')
    await new Promise((r) => setTimeout(r, 50))
    expect(sendApns).toHaveBeenCalledTimes(1)
  })

  it('the push gate reads quiet only through the 12-hour rule', () => {
    const src = fs.readFileSync(path.join(__dirname, '../../src/core/push/quiet-hold.ts'), 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '')
    expect(src.match(/\bgetQuiet\(/g)).toHaveLength(1)
    expect(src).toMatch(/async function rawPushQuiet\(\)[^{]*\{\s*const own = await getQuiet\(\)/)
    expect(src).not.toMatch(/\(await getQuiet\(\)\)\.active/)
  })
})
