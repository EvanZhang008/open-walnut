/**
 * LinkBacklog: bytes handed to one ordered socket that no answer has confirmed yet. An answer to a
 * frame confirms every byte handed before it; a later answer confirms what an earlier one did not.
 */
import { describe, expect, it } from 'vitest'
import { LinkBacklog, SocketBacklogs } from '../../src/providers/link-backlog.js'

describe('LinkBacklog', () => {
  it('counts what was handed until an answer to it, or to anything after it, arrives', () => {
    const b = new LinkBacklog()
    const upload = b.hand(1_000_000)          // a 1 MB part
    b.hand(2_000)                              // a stream frame with no reply
    const ping = b.mark()                      // a ping after both
    expect(b.unconfirmed).toBe(1_002_000)
    b.confirm(upload)                          // the part's reply: the stream frame is still on its way
    expect(b.unconfirmed).toBe(2_000)
    b.confirm(ping)                            // the ping's pong: everything before it arrived
    expect(b.unconfirmed).toBe(0)
  })

  it('a late answer to an earlier frame never takes back what a later one confirmed', () => {
    const b = new LinkBacklog()
    const first = b.hand(500)
    const second = b.hand(500)
    b.confirm(second)
    b.confirm(first)
    expect(b.unconfirmed).toBe(0)
    b.hand(300)
    expect(b.unconfirmed).toBe(300)
  })

  it('one backlog per socket: a socket dialled again starts with none, and an absent one counts none', () => {
    const backlogs = new SocketBacklogs<object>()
    const oldSocket = {}
    const newSocket = {}
    backlogs.of(oldSocket).hand(400_000)
    expect(backlogs.unconfirmed(newSocket)).toBe(0)
    expect(backlogs.unconfirmed(oldSocket, null, undefined)).toBe(400_000)
    backlogs.of(newSocket).hand(10)
    expect(backlogs.unconfirmed(oldSocket, newSocket)).toBe(400_010)
  })
})
