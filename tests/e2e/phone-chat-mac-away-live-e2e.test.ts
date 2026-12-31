/**
 * The phone's words for a session that runs on another machine than the Mac, while the Mac is away.
 *
 * Where the session runs decides: its machine is up, so the words go there within seconds, once and in
 * the order they were sent, whether the Mac fell asleep, lost its network or was shut down, whether the
 * session was stopped or in the middle of a turn, and whether the Mac had been gone for a while or went
 * in the very moment of the send, with a relay to it already out. When the Mac is back it hands on no
 * second copy of any of them. Nor does the phone read that they wait for the Mac: they do not.
 *
 * Real here: the companion, the Mac's server and daemon, the dev host's daemon and every link between
 * them (helpers/live-twin-mac.ts). Only the Claude CLI is a stand-in.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { liveWallsAvailable } from '../helpers/live-isolation.js'
import { daemonStatus, inboxOf } from '../helpers/live-daemon.js'
import { LEADER_RESTART_GRACE_MS } from '../../src/core/leader/protocol.js'
import {
  KEEPER, S, T, WAYS, api, companionHearsMac, companionLeads, macGoes, macHoldsDevboxAgain, macIsUp, macReturns, phone,
  setupTwinMac, sleep, teardownTwinMac, waitFor, world, type Way,
} from '../helpers/live-twin-mac.js'

type When = 'gone for a while' | 'going this moment'
const NUMBERS = [1, 2, 3] as const

const tag = (way: Way, when: When): string => `${way}-${when}`.replaceAll(' ', '-')
const gate = (way: Way, when: When): string => path.join(world.base, `gate-${tag(way, when)}`)
const words = (way: Way, when: When, n: number): string => `Message ${n} of ${tag(way, when)}`
const send = (id: string, text: string) => phone(`/api/v1/sessions/${S}/messages`, { method: 'POST', body: JSON.stringify({ text, messageId: id }) })
const places = (text: string): number[] => inboxOf(world.devbox, S).flatMap((m, i) => (m.includes(text) ? [i] : []))
const companionSaid = (id: string): string[] => world.companion.log.split('\n').filter((l) => l.includes(id))

/** Each message once, in the order sent. */
function expectOnceInOrder(way: Way, when: When): void {
  const at = NUMBERS.map((n) => places(words(way, when, n)))
  expect(at.map((p) => p.length)).toEqual([1, 1, 1])
  expect(at.map((p) => p[0])).toEqual(at.map((p) => p[0]!).sort((a, b) => a - b))
}

/**
 * The Mac's delivery ledger, once it heard of them: each was his, queued, written and read, though the
 * Mac wrote none of their lines (core/sessions/delivery-ledger-one.ts).
 */
async function expectReadInTheLedger(way: Way, when: When): Promise<void> {
  for (const n of NUMBERS) {
    const id = `qm-${tag(way, when)}-${n}`
    let last: unknown
    const read = await waitFor(async () => {
      last = (await api(world.primary, `/api/delivery?id=${id}`)).json.messages?.[0]
      return (last as { steps?: Array<{ step: string }> } | undefined)?.steps?.some((s) => s.step === 'turn_ok') === true
    }, 90_000, `${id} to read as read and answered`).then(() => true, () => false)
    const steps = (last as { steps?: Array<{ step: string; via?: string }> } | undefined)?.steps ?? []
    process.stderr.write(`\nLEDGER ${id}: ${steps.map((s) => s.step + (s.via ? `(${s.via})` : '')).join(' ')}\n`)
    expect(read, JSON.stringify(last)).toBe(true)
    expect(steps.map((s) => s.step)).toEqual(expect.arrayContaining(['queued', 'written', 'read', 'turn_ok']))
  }
}

/** Every way the phone hears that a message waits for the Mac: an answer that names it, a queue row that does or is `held`. */
const namesTheMac = (shown: unknown): boolean => /"(waitingForName|heldNote)":"[^"]*\bMac\b|"status":"held"/.test(JSON.stringify(shown))

/** Three sends in a row; the first keeps its turn running until the gate file exists. */
async function sendThree(way: Way, when: When, withinMs: number): Promise<void> {
  const report: unknown[] = []
  const started: Array<{ n: number; at: number }> = []
  // What the page reads meanwhile, as an open chat does.
  const shown: unknown[] = []
  let reading = true
  const page = (async () => {
    while (reading) {
      await phone(`/api/v1/sessions/${S}/queue`).then((q) => { shown.push(q.json) }, () => {})
      await sleep(500)
    }
  })()
  let all = true
  try {
    for (const n of NUMBERS) {
      const at = Date.now()
      const r = await send(`qm-${tag(way, when)}-${n}`, words(way, when, n) + (n === 1 ? ` HOLD:${gate(way, when)}` : ''))
      expect(r.status, r.text).toBe(202)
      started.push({ n, at })
      shown.push(r.json)
      report.push({ n, answeredMs: r.ms, answer: r.json })
    }
    for (const { n, at } of started) {
      const there = await waitFor(() => places(words(way, when, n)).length >= 1, Math.max(1_000, at + withinMs - Date.now()), `message ${n}`).then(() => true, () => false)
      if (!there) { all = false; report.push({ n, notAtCliAfterMs: Date.now() - at, log: companionSaid(`qm-${tag(way, when)}-${n}`) }) }
      else report.push({ n, atCliWithinMs: Date.now() - at })
    }
  } finally { reading = false; await page }
  const wrong = shown.filter(namesTheMac)
  report.push({ readings: shown.length, namingTheMac: wrong })
  process.stderr.write(`\nREPORT ${way}, ${when}: ${JSON.stringify(report, null, 1)}\n`)
  fs.writeFileSync(gate(way, when), '')
  expect(all, JSON.stringify(report)).toBe(true)
  expect(wrong).toEqual([])
}

describe.skipIf(!liveWallsAvailable())('the phone writes to a session off the Mac while the Mac is away (real servers, real daemon)', () => {
  beforeAll(() => setupTwinMac('pca-', '', { cliNamesLines: true }), 400_000)
  afterAll(() => teardownTwinMac(), 600_000)

  for (const way of WAYS) {
    it(`${way}, gone for a while: a stopped session takes the words, then takes more mid-turn`, async () => {
      const when: When = 'gone for a while'
      await macIsUp()
      const before = `Before ${tag(way, when)}`
      expect((await send(`qm-before-${tag(way, when)}`, before)).status).toBe(202)
      await waitFor(() => places(before).length === 1, 60_000, 'the message sent with the Mac up')
      process.kill(Number((await daemonStatus(world.devbox, S)).pid), 'SIGTERM')
      await waitFor(async () => (await daemonStatus(world.devbox, S)).alive !== true, 30_000, 'the session\'s CLI to end')
      await macGoes(way)
      await waitFor(async () => !(await companionHearsMac()), 120_000, 'the companion to know the Mac does not answer')
      const grace = way === 'shut down' ? LEADER_RESTART_GRACE_MS : 0
      await waitFor(async () => (await companionLeads()).some((l) => l.host === KEEPER), grace + 6 * T + 60_000, 'the companion to lead the dev host')
      await sendThree(way, when, 20_000)
    }, 900_000)

    it(`${way}, back again: nothing is sent a second time`, async () => {
      await macReturns(way)
      await macHoldsDevboxAgain()
      await sleep(4 * T)
      expectOnceInOrder(way, 'gone for a while')
      await expectReadInTheLedger(way, 'gone for a while')
    }, 400_000)

    it(`${way}, going this moment: the words do not wait for the Mac to come back`, async () => {
      const when: When = 'going this moment'
      await macIsUp()
      const before = `Before ${tag(way, when)}`
      expect((await send(`qm-before-${tag(way, when)}`, before)).status).toBe(202)
      await waitFor(() => places(before).length === 1, 60_000, 'the message sent with the Mac up')
      await macGoes(way)
      await sendThree(way, when, 60_000)
    }, 400_000)

    it(`${way}, back again: a relay that was out to it is no second copy`, async () => {
      await macReturns(way)
      await macHoldsDevboxAgain()
      await sleep(4 * T)
      expectOnceInOrder(way, 'going this moment')
      await expectReadInTheLedger(way, 'going this moment')
    }, 400_000)
  }
})
