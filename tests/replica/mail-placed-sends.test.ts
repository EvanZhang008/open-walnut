/**
 * The mail plugin on a host replica that runs it for its leader (the experiment plugin_backend_on_host):
 * a write to the person's mail account is one counted send under the action that asked for it, so a
 * handover never makes one twice; a mail's send keeps its idempotency key as its op id; and the IMAP
 * connection is a read session while every change rides a counted send. The leader's side is the real
 * route module on a fake permit runtime (as tests/replica/leader-sends.test.ts). Fake data only.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-replica-mail-sends'))

const doors = await import('../../src/core/leader/switch/doors.js')
const { answerBackendLeader } = await import('../../src/core/plugins/backend-leader-door.js')
const { installBackendLeaderSends } = await import('../../src/core/plugins/backend-leader-sends.js')
const { setPluginBackendAnswers } = await import('../../src/core/plugins/backend-elsewhere.js')
const { installReplicaLeaderSends } = await import('../../src/replica/leader-sends.js')
const { openSendJournal, sendJournalFile } = await import('../../src/replica/send-journal.js')
const outward = await import('../../src/core/plugins/outward-send.js')
const { placedConnectionRefusal } = await import('../../src/core/plugins/placed-code-guard.js')
const { MAIL_WRITE_SEND, MAIL_UNSUBSCRIBE_SEND } = await import('../../src/integrations/mail/counted-write.js')
const { BACKEND_LEADER_PREFIX, parsePluginSendOpId, pluginSendOpId } = await import('../../src/lib/plugin-backend-names.js')
type SendPermit = import('../../src/core/plugins/backend-leader-sends.js').SendPermit

const FROM = { hostKey: 'host-h', machineId: 'machine-h' }
const states = new Map<string, string>()
const began: Array<[string, string]> = []
const permit: SendPermit = {
  trial: false,
  runtime: {
    async beginSend(kind, opId) {
      const known = states.get(opId)
      if (known) throw doors.doorRefusal(`op ${opId} is ${known} already: never sent again`, known as 'sent')
      began.push([kind, opId])
      states.set(opId, 'sending')
    },
    reportSend(opId, outcome) { states.set(opId, outcome) },
    sendStatus(opId) { return (states.get(opId) ?? 'free') as never },
  },
}
const client = {
  async call(route: string, body: Record<string, unknown>) {
    const a = await answerBackendLeader(FROM, 'POST', `${BACKEND_LEADER_PREFIX}${route}`, async () => body)
    return { status: a.status, json: a.json as Record<string, unknown> }
  },
}

let removeRoutes: () => void
let replica: ReturnType<typeof installReplicaLeaderSends>
let seq = 0

beforeEach(() => {
  states.clear(); began.length = 0
  setPluginBackendAnswers({ elsewhere: () => null, heldOn: (id) => (id.startsWith('mail') ? 'host-h' : null) })
  removeRoutes = installBackendLeaderSends({ permit: async () => permit })
  replica = installReplicaLeaderSends(client, { retryMs: [0, 0], journal: openSendJournal(`${sendJournalFile()}.${process.pid}.${++seq}`) })
})
afterEach(() => {
  replica.uninstall(); removeRoutes(); setPluginBackendAnswers(null); doors.holdAccountDoorsUntilLeader(null)
})

describe('the mail plugin\'s writes on a machine that runs it for the leader', () => {
  it('a flag, a move, an invite answer or an unsubscribe is one counted send: asked again as the same action, it is refused and not made', async () => {
    const write = vi.fn(async () => 'done')
    for (const [name, options] of [['mail-read', MAIL_WRITE_SEND], ['mail-move', MAIL_WRITE_SEND], ['mail-invite', MAIL_WRITE_SEND], ['mail-unsubscribe', MAIL_UNSUBSCRIBE_SEND]] as const) {
      write.mockClear()
      // The leader forwards one action under its own id; its retry after a lost answer carries the same one.
      const act = () => outward.runAsPlugin('mail-imap', () => outward.withActionId(`call:${name}`, () => outward.withOutwardSend(outward.actionSendId(name), write, options)))
      await expect(act()).resolves.toBe('done')
      await expect(act()).rejects.toThrow(/ended as sent: it is not sent again under this id/)
      expect(write, name).toHaveBeenCalledOnce()
    }
    // Each was counted by the leader under the plugin `mail`, in the door of its kind.
    expect(began.map(([kind]) => kind)).toEqual(['mail-write', 'mail-write', 'mail-write', 'mail-unsubscribe'])
    for (const [, opId] of began) expect(opId).toMatch(/^plugin-backend:mail:mail-/)
  })

  it('two different actions are two sends, and a write the leader will not count is not made', async () => {
    const write = vi.fn(async () => 'done')
    await outward.runAsPlugin('mail', () => outward.withOutwardSend(outward.actionSendId('mail-read'), write, MAIL_WRITE_SEND))
    await outward.runAsPlugin('mail', () => outward.withOutwardSend(outward.actionSendId('mail-read'), write, MAIL_WRITE_SEND))
    expect(write).toHaveBeenCalledTimes(2)
    // While the sender's path says no (the leader says a send is known), the write is not made.
    const refused = vi.fn(async () => 'never')
    states.set('plugin-backend:mail:mail-move:k', 'sent')
    await expect(outward.runAsPlugin('mail', () => outward.withOutwardSend('mail-move:k', refused, MAIL_WRITE_SEND))).rejects.toThrow()
    expect(refused).not.toHaveBeenCalled()
  })

  it('a mail\'s send keeps its idempotency key as its op id: made on the machine that runs it, never again on the leader after a handover', async () => {
    await doors.beginOutwardSend('mail-send', 'mail:key-1')
    doors.reportOutwardSend('mail:key-1', 'sent')
    // The leader counts it under the very op id its own mail sends use (mail/sends.ts), not a second one.
    expect(began).toEqual([['mail-send', 'mail:key-1']])
    expect(pluginSendOpId('mail', 'mail:key-1')).toBe('mail:key-1')
    expect(pluginSendOpId('mail', 'mail-read:abc')).toBe('plugin-backend:mail:mail-read:abc')
    expect(parsePluginSendOpId('mail:key-1')).toEqual({ pluginId: 'mail', sendId: 'mail:key-1' })
    expect(parsePluginSendOpId('plugin-backend:mail:mail-read:abc')).toEqual({ pluginId: 'mail', sendId: 'mail-read:abc' })
    // After the handover the leader (or another machine) begins the same key: refused with how it ended.
    await expect(doors.beginOutwardSend('mail-send', 'mail:key-1')).rejects.toMatchObject({ opKnown: true })
    // A send's provider call runs in an approved scope: the plugin's write inside it is let through the guard.
    const seen = outward.runAsPlugin('mail', () => outward.runApprovedSend('mail', () => outward.placedPluginWriteRefusal(true, { method: 'CONNECT', host: 'smtp.example.test' })))
    expect(seen).toBeNull()
    // The sync door cannot ask the leader, so the pre-check of an approval is skipped on such a replica (approvals.ts).
    expect(doors.replicaSendPathInstalled()).toBe(true)
  })

  it('the IMAP connection is a read session: let through to its account host only, and what is sent on it is counted by the writes above', () => {
    const refusal = (host: string) => outward.runAsPlugin('mail-imap', () => placedConnectionRefusal('a socket', host))
    expect(refusal('imap.example.test')).toBeInstanceOf(Error)
    const inSession = (host: string, to: string) => outward.runAsPlugin('mail-imap', () => outward.asAccountConnection(host, () => placedConnectionRefusal('a socket', to)))
    expect(inSession('imap.example.test', 'imap.example.test')).toBeNull()
    expect(inSession('IMAP.example.test', 'imap.example.test')).toBeNull()
    // Another host in the same session, or a datagram-like write, is still refused.
    expect(inSession('imap.example.test', 'evil.example.test')).toBeInstanceOf(Error)
    // Outside a plugin's scope (the leader's own code) it is a plain call.
    expect(outward.asAccountConnection('imap.example.test', () => 'plain')).toBe('plain')
  })
})
