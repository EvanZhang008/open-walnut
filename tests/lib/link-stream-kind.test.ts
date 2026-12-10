/**
 * Every open stream knows what it is, so the wire meter can name the stream its data came on.
 * 2026-12-10: the Mac server took 375 MB of `stream-data` from one host in its first 11 minutes
 * (the `memory burst` line's wireText), and the meter said only "stream-data": every stream on a
 * link looked the same. daemon-connection.ts inboundLabel now labels the data with kindOf(sid);
 * the ratchet at the end keeps it doing so.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { createStreamEndpoint } from '../../src/lib/link-stream.js'

function endpoint() {
  const sent: Array<Record<string, unknown>> = []
  const ep = createStreamEndpoint({
    send: (f) => { sent.push(f) },
    openTimeoutMs: 1000,
    accept: () => () => {},
  })
  /** Answer the newest open as the far side would. */
  const accept = () => {
    const open = [...sent].reverse().find((f) => f.cmd === 'stream.open')!
    ep.handle({ ev: 'stream-accept', sid: open.sid })
    return open.sid as string
  }
  return { ep, sent, accept }
}

describe('a stream names its kind', () => {
  it('an opened stream: its purpose, else the port or the terminal it plugs into', async () => {
    const { ep, accept } = endpoint()
    const a = ep.open('follower', { purpose: 'session-channel' }); const sa = accept(); await a
    const b = ep.openPort(8080, '127.0.0.1'); const sb = accept(); await b
    const c = ep.openPty('bash', { cols: 80, rows: 24 }); const sc = accept(); await c
    const d = ep.open('companion'); const sd = accept(); await d
    expect(ep.kindOf!(sa)).toBe('session-channel')
    expect(ep.kindOf!(sb)).toBe('port:8080')
    expect(ep.kindOf!(sc)).toBe('pty')
    expect(ep.kindOf!(sd)).toBe('companion')
  })

  it('a stream the far side opened: its purpose, else who opened it and the port', () => {
    const { ep } = endpoint()
    ep.handle({ ev: 'stream-open', sid: 'r1', from: 'follower', purpose: 'replica' })
    ep.handle({ ev: 'stream-open', sid: 'r2', from: 'hub', port: 18403 })
    ep.handle({ ev: 'stream-open', sid: 'r3', from: 'companion' })
    expect(ep.kindOf!('r1')).toBe('replica')
    expect(ep.kindOf!('r2')).toBe('hub:18403')
    expect(ep.kindOf!('r3')).toBe('companion')
    expect(ep.kindOf!('r9')).toBeNull()
  })
})

describe('ratchet: the inbound wire meter names the stream of stream data', () => {
  it('daemon-connection.ts labels stream-data with the stream kind', () => {
    const src = fs.readFileSync(path.join(__dirname, '../../src/providers/daemon-connection.ts'), 'utf8')
    const body = src.slice(src.indexOf('private inboundLabel('), src.indexOf('private inboundLabel(') + 600)
    expect(body).toMatch(/stream-data/)
    expect(body).toMatch(/kindOf/)
  })
})
