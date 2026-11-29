/**
 * The calendar's writes on a host replica that runs it for its leader (the experiment
 * plugin_backend_on_host): each create, move and delete is one counted send (plugins/outward-send.ts)
 * under a stable id of what it writes, so it goes once, a repeat of the same write is not made again,
 * and nothing is written while the leader is away. Before, the sync door refused every calendar write
 * there. With the sender not installed a write is what it was. The leader's side is the real route
 * module on a fake permit; the calendar source is the test's mock. Fake names only.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-calendar-placed-send'))

const doors = await import('../../src/core/leader/switch/doors.js')
const { answerBackendLeader } = await import('../../src/core/plugins/backend-leader-door.js')
const { installBackendLeaderSends } = await import('../../src/core/plugins/backend-leader-sends.js')
const { setPluginBackendAnswers } = await import('../../src/core/plugins/backend-elsewhere.js')
const { installReplicaLeaderSends } = await import('../../src/replica/leader-sends.js')
const { LeaderAway } = await import('../../src/replica/backend-leader-client.js')
const { openSendJournal, sendJournalFile, _forgetSendJournalsForTesting } = await import('../../src/replica/send-journal.js')
const { BACKEND_LEADER_PREFIX } = await import('../../src/lib/plugin-backend-names.js')
const { CalendarService } = await import('../../src/integrations/calendar/service.js')
const { createMockCalendarSource } = await import('../helpers/mock-calendar-source.js')

const states = new Map<string, string>()
const permit = {
  trial: false,
  runtime: {
    async beginSend(_kind: string, opId: string) {
      const known = states.get(opId)
      if (known) throw doors.doorRefusal(`op ${opId} is ${known} already: never sent again`, known as 'sent')
      states.set(opId, 'sending')
    },
    reportSend(opId: string, outcome: 'sent' | 'not-sent' | 'unknown') { if (outcome !== 'unknown') states.set(opId, outcome) },
    sendStatus(opId: string) { return (states.get(opId) ?? 'free') as never },
  },
}
let away = false
const begins: string[] = []
const client = {
  async call(route: string, body: Record<string, unknown>) {
    if (away) throw new LeaderAway('no link')
    if (route === 'send/begin') begins.push(`${String(body.kind)} ${String(body.opId).split(':')[0]}`)
    const a = await answerBackendLeader({ hostKey: 'host-a', machineId: 'machine-a' }, 'POST', `${BACKEND_LEADER_PREFIX}${route}`, async () => body)
    return { status: a.status, json: a.json as Record<string, unknown> }
  },
}

let mock: ReturnType<typeof createMockCalendarSource>
let service: InstanceType<typeof CalendarService>
let removeRoutes: () => void
let replica: ReturnType<typeof installReplicaLeaderSends> | null = null
let seq = 0
const block = { calendarId: 'cal-home', title: 'Focus block', start: '2026-08-05T14:00:00', end: '2026-08-05T15:00:00' }
const writes = () => mock.state.calls.filter((c) => c.method !== 'getEvent' && c.method !== 'listEvents').map((c) => c.method)

beforeEach(() => {
  states.clear(); begins.length = 0; away = false
  mock = createMockCalendarSource({ events: [] })
  service = new CalendarService(mock.source)
  setPluginBackendAnswers({ elsewhere: () => null, heldOn: (id) => (id === 'calendar' ? 'host-a' : null) })
  removeRoutes = installBackendLeaderSends({ permit: async () => permit })
})
afterEach(() => {
  replica?.uninstall(); replica = null
  removeRoutes(); setPluginBackendAnswers(null)
  doors.holdAccountDoorsUntilLeader(null)
  _forgetSendJournalsForTesting()
})

function onReplica(): void {
  replica = installReplicaLeaderSends(client, { retryMs: [0], journal: openSendJournal(`${sendJournalFile()}.calendar-${process.pid}-${++seq}`) })
}

describe('the calendar on the machine that led before', () => {
  it('creates, moves and deletes an event, each counted once by the leader under the calendar\'s door', async () => {
    onReplica()
    const made = await service.createEvent(block)
    await service.updateEvent(made.id, { start: '2026-08-05T15:00:00', end: '2026-08-05T16:00:00' })
    await service.deleteEvent(made.id)
    await replica!.settled()
    expect(writes()).toEqual(['createEvent', 'updateEvent', 'deleteEvent'])
    expect(begins).toEqual(['calendar-write calendar-create', 'calendar-write calendar-update', 'calendar-write calendar-delete'])
    expect([...states.values()]).toEqual(['sent', 'sent', 'sent'])
  })

  it('the same create asked again is the same send: it is not made a second time', async () => {
    onReplica()
    await service.createEvent(block)
    await replica!.settled()
    await expect(service.createEvent(block)).rejects.toThrow(/never sent again/)
    expect(writes()).toEqual(['createEvent'])
  })

  it('writes nothing while the leader is away, and says so', async () => {
    onReplica()
    away = true
    await expect(service.createEvent(block)).rejects.toThrow(/leader is away/)
    expect(writes()).toEqual([])
  })
})

describe('as before', () => {
  it('with no sender installed a write is what it was: made, made again, and nobody asked', async () => {
    await service.createEvent(block)
    await service.createEvent(block)
    expect(writes()).toEqual(['createEvent', 'createEvent'])
    expect(begins).toEqual([])
  })
})
