/**
 * The phone writes to a session the dev box keeps as another Walnut's while the Mac is away, with
 * the real servers: the companion keeps the words for the Mac, and the Mac, back, hands them to the
 * session once.
 *
 * 2026-11-25 (Evan, relayed by the Walnut VP): with the Mac asleep, an Action Button send to the
 * CEO's chat on the dev box was refused by its daemon as "a session of another Walnut" (the
 * session's start home was not the home the companion's bridge link speaks for), and the companion
 * answered 503 with nothing kept: the words were lost. The dev box refuses that session to every
 * bridge, the backup lead included, while the Mac's own link still reaches it.
 *
 * Here S2 sits on the dev box beside S, started by another Walnut's home but filed by the Mac (its
 * task, its record). For each of the three ways the Mac goes away (sleep, network loss, shutdown;
 * tests/helpers/live-twin-mac.ts):
 *   1. the phone sends to S2: a 202 within 10 s that says it is held (`queued: true`), never a
 *      503; a retry under the same id is the same held send; S2's CLI gets nothing meanwhile;
 *   2. the Mac back hands it to S2 once (and the retry adds nothing).
 * Only the Claude CLI is a mock.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import os from 'node:os'
import path from 'node:path'
import { liveWallsAvailable } from '../helpers/live-isolation.js'
import { inboxOf } from '../helpers/live-daemon.js'
import {
  KEEPER, S, T, WAYS, companionHearsMac, macGoes, macHoldsDevboxAgain, macIsUp, macReturns, phone,
  setupTwinMac, sleep, teardownTwinMac, waitFor, world, type Way,
} from '../helpers/live-twin-mac.js'

const S2 = 'eeeeeeee-5555-4555-8555-555555555555'
/** The home that started S2 on the dev box: a Walnut other than the Mac's (never one that exists). */
const ANOTHER_HOME = path.join(os.tmpdir(), 'walnut-pso-another-walnut')

/** The Mac files S2 as its own (the CEO's chat), on the dev box beside S, in S's folder. */
const FIRST_BOOT = `
  const beside = await st.getSessionByClaudeId(${JSON.stringify(S)})
  await st.createSessionRecord(${JSON.stringify(S2)}, task.id, 'Acme', beside.cwd, { host: ${JSON.stringify(KEEPER)}, title: 'The CEO', initialProcessStatus: 'idle' })
  out.s2 = ${JSON.stringify(S2)}
`

const tagOf = (way: Way): string => way.replace(' ', '-')
const textOf = (way: Way): string => `For the CEO while the Mac is ${way}: move the review to Thursday`
const sendS2 = (way: Way) => phone(`/api/v1/sessions/${S2}/messages`, {
  method: 'POST', body: JSON.stringify({ text: textOf(way), messageId: `qm-s2-${tagOf(way)}` }),
})

describe.skipIf(!liveWallsAvailable())('the phone writes to a session another Walnut started while the Mac is away (real servers, real daemon)', () => {
  beforeAll(() => setupTwinMac('pso-', FIRST_BOOT, { devboxSessions: [{ sid: S2, home: ANOTHER_HOME }] }), 400_000)
  afterAll(() => teardownTwinMac(), 600_000)

  it('the Mac is up and leads the dev box, and the phone reads S2 on the companion', async () => {
    await macIsUp()
    await waitFor(async () => (await phone(`/api/v1/sessions/${S2}`)).status === 200, 120_000, 'S2 on the companion')
  }, 300_000)

  for (const way of WAYS) {
    it(`the Mac is ${way}: the send to the other Walnut's session is held at once, never a 503, and a retry adds nothing`, async () => {
      await macGoes(way)
      await waitFor(async () => !(await companionHearsMac()), 120_000, 'the companion to know the Mac does not answer')
      const sentAt = Date.now()
      const sent = await sendS2(way)
      expect(Date.now() - sentAt, 'the phone waited past its answer').toBeLessThan(10_000)
      expect(sent.status, JSON.stringify(sent.json).slice(0, 400)).toBe(202)
      expect(sent.json.queued, JSON.stringify(sent.json).slice(0, 400)).toBe(true)
      const again = await sendS2(way)
      expect(again.status, JSON.stringify(again.json).slice(0, 400)).toBe(202)
      expect(again.json.queued).toBe(true)
      // Long enough for a direct delivery to show if the companion had made one.
      await sleep(T)
      expect(inboxOf(world.devbox, S2).filter((m) => m.includes(textOf(way))), 'S2 got the words while the Mac was away').toEqual([])
    }, 300_000)

    it(`the Mac is back after being ${way}: S2 gets the words once`, async () => {
      await macReturns(way)
      await macHoldsDevboxAgain()
      await waitFor(() => inboxOf(world.devbox, S2).some((m) => m.includes(textOf(way))), 180_000, 'the words at S2\'s CLI')
      // Long enough for a second hand-over or a redelivery to show.
      await sleep(2 * T)
      expect(inboxOf(world.devbox, S2).filter((m) => m.includes(textOf(way)))).toHaveLength(1)
    }, 400_000)
  }
})
