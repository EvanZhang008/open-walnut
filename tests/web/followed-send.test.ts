/**
 * Words sent from an earlier session of a task go to its current one. The panel that follows them there draws them
 * from its first frame, however long the engine takes to answer: the queue read shows a message only until the engine
 * took it, and its history holds it only later.
 */
import { describe, expect, it } from 'vitest'
import { followedSendSettled, followedSends, noteFollowedSend, onFollowedSend, takeFollowedArrival } from '../../web/src/hooks/followed-send'

const bubble = (queueId: string, text: string) => ({ role: 'user', text, timestamp: '2027-01-01T00:00:00.000Z', queueId, status: 'received' }) as never
const shown = (sid: string, now?: number) => followedSends(sid, now).map((b) => b.text)

describe('a message sent from an earlier session', () => {
  it('is drawn in the session it went to, with the ones sent before it, and nowhere else', () => {
    noteFollowedSend('now-1', bubble('qm-1', 'Water the ferns.'))
    noteFollowedSend('now-1', bubble('qm-2', 'And the moss.'))
    expect(shown('now-1')).toEqual(['Water the ferns.', 'And the moss.'])
    expect(shown('elsewhere')).toEqual([])
  })

  it('brings the chat to its end once, for each message that brought the panel there', () => {
    noteFollowedSend('now-2', bubble('qm-3', 'Water the ferns.'))
    expect([takeFollowedArrival('now-2'), takeFollowedArrival('now-2'), takeFollowedArrival('elsewhere')]).toEqual([true, false, false])
    noteFollowedSend('now-2', bubble('qm-4', 'And the moss.'))
    expect(takeFollowedArrival('now-2')).toBe(true)
  })

  it('goes straight into that session\'s chat when it is open already, and waits for no opening then', () => {
    const got: string[] = []
    const off = onFollowedSend('now-4', (b) => got.push(b.text))
    noteFollowedSend('now-4', bubble('qm-7', 'Water the ferns.'))
    expect([got, shown('now-4'), takeFollowedArrival('now-4')]).toEqual([['Water the ferns.'], [], false])
    off()
    noteFollowedSend('now-4', bubble('qm-8', 'And the moss.'))
    expect([got, shown('now-4')]).toEqual([['Water the ferns.'], ['And the moss.']])
  })

  it('is left to the chat once its turn is over, and after a minute', () => {
    const at = Date.now()
    noteFollowedSend('now-3', bubble('qm-5', 'Water the ferns.'), at)
    noteFollowedSend('now-3', bubble('qm-6', 'And the moss.'), at)
    followedSendSettled(['qm-5'])
    expect(shown('now-3', at)).toEqual(['And the moss.'])
    expect(shown('now-3', at + 60_001)).toEqual([])
    expect(takeFollowedArrival('now-3', at + 60_001)).toBe(false)
  })
})
