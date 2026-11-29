/**
 * A host replica's plugin sends when an answer is lost (replica/leader-sends.ts, its journal
 * replica/send-journal.ts, and the leader's send/status and send/report routes,
 * plugins/backend-leader-sends.ts): a begin the leader counted but whose yes never arrived is settled
 * as not sent and goes once under the next attempt number, by itself at the next start too; a send
 * this machine may have made when it stopped is reported unknown, never sent again and listed; a
 * report that did not arrive is sent again. The leader's side is the real route module on a fake
 * permit that keeps what the real one keeps (an op begun is 'sending' until its report, and one
 * reported unknown stays so and is listed). Fake plugin names only.
 */
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest'
import fs from 'node:fs'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-replica-lost-answers'))

const doors = await import('../../src/core/leader/switch/doors.js')
const { answerBackendLeader } = await import('../../src/core/plugins/backend-leader-door.js')
const { installBackendLeaderSends } = await import('../../src/core/plugins/backend-leader-sends.js')
const { setPluginBackendAnswers } = await import('../../src/core/plugins/backend-elsewhere.js')
const { installReplicaLeaderSends } = await import('../../src/replica/leader-sends.js')
const { LeaderAway } = await import('../../src/replica/backend-leader-client.js')
const { openSendJournal, sendJournalFile, _forgetSendJournalsForTesting } = await import('../../src/replica/send-journal.js')
const outward = await import('../../src/core/plugins/outward-send.js')
const { BACKEND_LEADER_PREFIX } = await import('../../src/lib/plugin-backend-names.js')
type SendPermit = import('../../src/core/plugins/backend-leader-sends.js').SendPermit

const FROM = { hostKey: 'host-a', machineId: 'machine-a' }
// What leaves is recorded instead of sent: the network guard wraps this once the sender is installed.
const realFetch = globalThis.fetch
globalThis.fetch = (async () => new Response('{}')) as typeof fetch
const OP = (sendId: string) => `plugin-backend:acme:${sendId}`

/** The leader's permit, as the runtime keeps it: 'sending' from a begin until its report. */
const states = new Map<string, string>()
const inflight = new Set<string>()
const listed: string[] = []
const permit: SendPermit = {
  trial: false,
  runtime: {
    async beginSend(_kind, opId) {
      const known = states.get(opId)
      if (known) throw doors.doorRefusal(`op ${opId} is ${known} already: never sent again`, known as 'sent')
      states.set(opId, 'sending')
      inflight.add(opId)
    },
    reportSend(opId, outcome) {
      inflight.delete(opId)
      if (outcome === 'unknown') { if (states.get(opId) === 'sending') listed.push(opId); return }
      states.set(opId, outcome)
    },
    sendStatus(opId) { return (states.get(opId) ?? 'free') as never },
  },
}

/** The link: `dropBegin` loses the answer of that many begins after the leader ran them; `away` reaches nothing. */
let dropBegin = 0
let away = false
let awayFor: string | null = null
const routes: string[] = []
const client = {
  async call(route: string, body: Record<string, unknown>) {
    if (away || awayFor === route) throw new LeaderAway('no link')
    routes.push(`${route} ${String(body.opId)}${body.outcome ? ` ${String(body.outcome)}` : ''}`)
    const a = await answerBackendLeader(FROM, 'POST', `${BACKEND_LEADER_PREFIX}${route}`, async () => body)
    if (route === 'send/begin' && dropBegin > 0) { dropBegin -= 1; throw new LeaderAway('no answer within 10 s') }
    return { status: a.status, json: a.json as Record<string, unknown> }
  },
}

let file = ''
let seq = 0
let removeRoutes: () => void
let replica: ReturnType<typeof installReplicaLeaderSends> | null = null

/** One process of the replica: a journal read from its file as a new process reads it. */
async function start(): Promise<void> {
  replica?.uninstall()
  _forgetSendJournalsForTesting()
  replica = installReplicaLeaderSends(client, { retryMs: [0], journal: openSendJournal(file), leftoverRetryMs: 50 })
  await replica.settled()
}

beforeEach(() => {
  states.clear(); inflight.clear(); listed.length = 0; routes.length = 0
  dropBegin = 0; away = false; awayFor = null
  file = `${sendJournalFile()}.lost-${process.pid}-${++seq}`
  setPluginBackendAnswers({ elsewhere: () => null, heldOn: (id) => (id === 'acme' ? 'host-a' : null) })
  removeRoutes = installBackendLeaderSends({ permit: async () => permit })
})
afterAll(() => { globalThis.fetch = realFetch })
afterEach(() => {
  replica?.uninstall(); replica = null
  removeRoutes(); setPluginBackendAnswers(null)
  doors.holdAccountDoorsUntilLeader(null)
  _forgetSendJournalsForTesting()
})

/** One send of the plugin: its own write to the service, which the guard counts. */
const sendOnce = (sendId: string, sent: string[]) =>
  outward.withOutwardSend(sendId, async () => {
    sent.push(sendId)
    await fetch('https://tracker.example.test/rest/issue', { method: 'POST' })
    return 'ok'
  }, { pluginId: 'acme' })

describe('a begin whose answer is lost', () => {
  it('is settled before the same send id goes again: reported not sent, sent once under the next attempt, the leader holds no send in flight', async () => {
    await start()
    const sent: string[] = []
    dropBegin = 1
    await expect(sendOnce('k1', sent)).rejects.toThrow(/leader is away/)
    expect(states.get(OP('k1'))).toBe('sending')
    expect(sent).toEqual([])
    // The plugin tries again: the lost one is settled first, then it goes once.
    await expect(sendOnce('k1', sent)).resolves.toBe('ok')
    await replica!.settled()
    expect(sent).toEqual(['k1'])
    expect(states.get(OP('k1'))).toBe('not-sent')
    expect(states.get(OP('k1#2'))).toBe('sent')
    expect([...inflight]).toEqual([])
    expect(routes).toEqual([
      'send/begin k1', 'send/status k1', 'send/report k1 not-sent', 'send/begin k1#2', 'send/report k1#2 sent',
    ])
    expect(openSendJournal(file).entries()).toEqual([])
  })

  it('is settled by itself at the next start, with no retry of the plugin, and the send then goes once', async () => {
    await start()
    dropBegin = 1
    await expect(sendOnce('k2', [])).rejects.toThrow(/leader is away/)
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))[OP('k2')].state).toBe('asking')
    await start()
    expect(states.get(OP('k2'))).toBe('not-sent')
    expect([...inflight]).toEqual([])
    expect(fs.existsSync(file) ? Object.keys(JSON.parse(fs.readFileSync(file, 'utf8'))) : []).toEqual([])
    const sent: string[] = []
    await sendOnce('k2', sent)
    await replica!.settled()
    expect(sent).toEqual(['k2'])
    expect(states.get(OP('k2#2'))).toBe('sent')
  })

  it('while the leader stays away the leftover waits and is settled once it answers again', async () => {
    await start()
    dropBegin = 1
    await expect(sendOnce('k3', [])).rejects.toThrow(/leader is away/)
    away = true
    await start()
    expect(states.get(OP('k3'))).toBe('sending')
    away = false
    await vi.waitFor(() => expect(states.get(OP('k3'))).toBe('not-sent'), { timeout: 3_000 })
  })

  it('a begin the leader never received leaves nothing to settle but the look: the same id then goes as it is', async () => {
    await start()
    awayFor = 'send/begin'
    await expect(sendOnce('k4', [])).rejects.toThrow(/leader is away/)
    awayFor = null
    const sent: string[] = []
    await sendOnce('k4', sent)
    await replica!.settled()
    expect(sent).toEqual(['k4'])
    expect(states.get(OP('k4'))).toBe('sent')
    expect(routes).toEqual(['send/status k4', 'send/begin k4', 'send/report k4 sent'])
  })
})

describe('a send this machine may have made when it stopped', () => {
  it('is reported unknown at the next start: never sent again under its id, and listed for a person', async () => {
    await start()
    // Begun, then the process ends before the plugin's send returns (its report never made).
    await doors.beginOutwardSend('plugin-fetch', OP('k5'))
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))[OP('k5')].state).toBe('sending')
    await start()
    expect(listed).toEqual([OP('k5')])
    expect(states.get(OP('k5'))).toBe('sending')
    const sent: string[] = []
    await expect(sendOnce('k5', sent)).rejects.toThrow(/never sent again/)
    expect(sent).toEqual([])
  })
})

describe('a report that does not reach the leader', () => {
  it('is kept and sent again at the next start; its outcome then stands', async () => {
    await start()
    awayFor = 'send/report'
    const sent: string[] = []
    await sendOnce('k6', sent)
    await replica!.settled()
    expect(states.get(OP('k6'))).toBe('sending')
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))[OP('k6')]).toMatchObject({ state: 'reporting', outcome: 'sent' })
    awayFor = null
    await start()
    expect(states.get(OP('k6'))).toBe('sent')
    await expect(sendOnce('k6', sent)).rejects.toThrow(/never sent again/)
    expect(sent).toEqual(['k6'])
  })
})

describe('the leader sends the same op itself', () => {
  it('a not-sent from the other machine does not end an op the leader is sending under that id: that machine does not send it', async () => {
    await start()
    // This machine's begin never reached the leader ('asking' is left), and the leader then begins the
    // same op itself (a plugin it held for that machine, outward-send.ts) and is sending it.
    awayFor = 'send/begin'
    await expect(sendOnce('k7', [])).rejects.toThrow(/leader is away/)
    awayFor = null
    await permit.runtime.beginSend('plugin-fetch', OP('k7'))
    const sent: string[] = []
    await expect(sendOnce('k7', sent)).rejects.toThrow(/not sent again|being made by the leader/)
    expect(sent).toEqual([])
    expect(states.get(OP('k7'))).toBe('sending')
  })
})
