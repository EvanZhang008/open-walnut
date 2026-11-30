/**
 * Review round 3, N2: the words a queued or too-old mail send says name the machine that really holds the write
 * permission. On a machine that runs mail for its leader (a host replica with the leader send path) that is the
 * leader, never "this server". Fake data only.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { installReplicaOutwardSender, rememberSendGate } from '../../src/core/leader/switch/doors.js'
import { sentWithoutLetter } from '../../src/integrations/mail/agent-surface.js'
import { resumeTooOldWords } from '../../src/integrations/mail/approvals.js'

afterEach(() => { installReplicaOutwardSender(null); rememberSendGate(null) })

describe('who holds the write permission, in the words of a queued mail send', () => {
  it('on the leader itself it is this server', () => {
    expect(sentWithoutLetter({ sendId: 's1', state: 'approved' })).toContain('this server does not hold the write permission right now')
    expect(resumeTooOldWords()).toContain('this server did not hold the write permission')
  })

  it('on a machine that runs mail for its leader it is the leader, and the words say a server that does, not this one', () => {
    installReplicaOutwardSender({ begin: async () => {}, report: () => {}, status: async () => 'free' } as never)
    const queued = sentWithoutLetter({ sendId: 's1', state: 'approved' })
    expect(queued).toContain("Walnut's leader does not hold the write permission right now")
    expect(queued).not.toContain('this server')
    expect(resumeTooOldWords()).toContain("Walnut's leader did not hold the write permission")
    expect(resumeTooOldWords()).not.toContain('this server')
  })

  // Review round 4, M1: a plugin pinned on its machine keeps running while the gate is shut; its queued send says the real cause then.
  it('on a machine that runs mail for its leader, the queued words say why the leader could not count it, as it said last', () => {
    installReplicaOutwardSender({ begin: async () => {}, report: () => {}, status: async () => 'free' } as never)
    rememberSendGate('waiting')
    const waiting = sentWithoutLetter({ sendId: 's1', state: 'approved' })
    expect(waiting).toContain('Waiting for Walnut to reach the machines that confirm it can send, then try again.')
    expect(waiting).toContain('it goes out once the leader can count it')
    rememberSendGate('not-set-up')
    expect(sentWithoutLetter({ sendId: 's1', state: 'approved' })).toContain('once the leader switch is set up')
    // The leader counts again: the cause is gone and the words are the plain ones.
    rememberSendGate(null)
    expect(sentWithoutLetter({ sendId: 's1', state: 'approved' })).toContain("Walnut's leader does not hold the write permission right now")
  })
})
