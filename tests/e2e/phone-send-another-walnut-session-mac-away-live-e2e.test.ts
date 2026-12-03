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
 *   1. the companion leads the dev box, and the way through it is open: a send to S (started by
 *      the Mac's own Walnut) reaches S's CLI at once. So what S2 meets next is the dev box's
 *      refusal of another Walnut's session, not a missing link;
 *   2. the phone sends to S2: a 202 at once that says it is held (`queued: true`), never a
 *      503 and never held only because the companion's answer deadline ran out; a retry under the same id is the same held send; S2's CLI gets nothing meanwhile;
 *   3. the Mac back hands it to S2 once (and the retry adds nothing), and S still has its own once.
 * Only the Claude CLI is a mock.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import os from 'node:os'
import path from 'node:path'
import { liveWallsAvailable } from '../helpers/live-isolation.js'
import { inboxOf } from '../helpers/live-daemon.js'
import { LEADER_RESTART_GRACE_MS } from '../../src/core/leader/protocol.js'
import {
  KEEPER, S, T, WAYS, companionHearsMac, companionLeads, macGoes, macHoldsDevboxAgain, macIsUp, macReturns, phone,
  setupTwinMac, sleep, teardownTwinMac, waitFor, world, type Way,
} from '../helpers/live-twin-mac.js'

const S2 = 'eeeeeeee-5555-4555-8555-555555555555'
/** The home that started S2 on the dev box: a Walnut other than the Mac's (never one that exists). */
const ANOTHER_HOME = path.join(os.tmpdir(), 'walnut-pso-another-walnut')

/** The Mac files S2 as its own (the CEO's chat: a task of its own, a task has one session), on the
 * dev box beside S, in S's folder. */
const FIRST_BOOT = `
  const beside = await st.getSessionByClaudeId(${JSON.stringify(S)})
  const ceo = (await tm.addTask({ title: 'The CEO', project: 'Acme' })).task
  await st.createSessionRecord(${JSON.stringify(S2)}, ceo.id, 'Acme', beside.cwd, { host: ${JSON.stringify(KEEPER)}, title: 'The CEO', initialProcessStatus: 'idle' })
  out.s2 = ${JSON.stringify(S2)}
`

const tagOf = (way: Way): string => way.replace(' ', '-')
const textOf = (way: Way): string => `For the CEO while the Mac is ${way}: move the review to Thursday`
const sendS2 = (way: Way) => phone(`/api/v1/sessions/${S2}/messages`, {
  method: 'POST', body: JSON.stringify({ text: textOf(way), messageId: `qm-s2-${tagOf(way)}` }),
})
/**
 * Why the companion held `messageId`, in its own words, each time it did (cloud-session-send.ts
 * bankSend logs 'mobile session send held' with `why`).
 */
const heldWhy = (messageId: string): string[] => world.companion.log.split('\n')
  .filter((l) => l.includes('mobile session send held') && l.includes(messageId))
  .map((l) => /"why":"([^"]*)"/.exec(l)?.[1] ?? '')
/** What the phone sends S, the Mac's own Walnut's session, in the same window. */
const ownTextOf = (way: Way): string => `For S while the Mac is ${way}: the way through is open`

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
      // A graceful stop announced a restart: the companion waits that out first (backup-leader.ts).
      const leadWithin = way === 'shut down' ? LEADER_RESTART_GRACE_MS + 6 * T : 6 * T
      await waitFor(async () => (await companionLeads()).some((l) => l.host === KEEPER), leadWithin + 60_000, 'the companion to lead the dev box')
      // The way through is open: the Mac's own Walnut's session takes the phone's words at once.
      const own = await phone(`/api/v1/sessions/${S}/messages`, {
        method: 'POST', body: JSON.stringify({ text: ownTextOf(way), messageId: `qm-s-${tagOf(way)}` }),
      })
      expect(own.status, JSON.stringify(own.json).slice(0, 400)).toBe(202)
      await waitFor(() => inboxOf(world.devbox, S).some((m) => m.includes(ownTextOf(way))), 30_000, 'S\'s words at its CLI while the Mac is away')
      const sent = await sendS2(way)
      expect(sent.status, JSON.stringify(sent.json).slice(0, 400)).toBe(202)
      expect(sent.json.queued, JSON.stringify(sent.json).slice(0, 400)).toBe(true)
      // Held at once: on the dev box's refusal, never by a relay or a direct delivery still out when
      // the companion's answer deadline ran out (the slow path, which says so in its words).
      const why = await waitFor(() => heldWhy(`qm-s2-${tagOf(way)}`)[0], 120_000, 'the companion\'s word on why it held the send')
      expect(why, 'held on a refusal, not at the answer deadline').not.toMatch(/at the answer deadline/)
      const again = await sendS2(way)
      expect(again.status, JSON.stringify(again.json).slice(0, 400)).toBe(202)
      expect(again.json.queued).toBe(true)
      expect(again.json.messageId, 'a retry is the same send').toBe(sent.json.messageId)
      // Long enough for a direct delivery to show if the companion had made one.
      await sleep(T)
      expect(inboxOf(world.devbox, S2).filter((m) => m.includes(textOf(way))), 'S2 got the words while the Mac was away').toEqual([])
    }, 720_000)

    it(`the Mac is back after being ${way}: S2 gets the words once`, async () => {
      await macReturns(way)
      await macHoldsDevboxAgain()
      await waitFor(() => inboxOf(world.devbox, S2).some((m) => m.includes(textOf(way))), 180_000, 'the words at S2\'s CLI')
      // Long enough for a second hand-over or a redelivery to show.
      await sleep(2 * T)
      expect(inboxOf(world.devbox, S2).filter((m) => m.includes(textOf(way)))).toHaveLength(1)
      expect(inboxOf(world.devbox, S).filter((m) => m.includes(ownTextOf(way))), 'S got its words other than once').toHaveLength(1)
    }, 400_000)
  }
})
