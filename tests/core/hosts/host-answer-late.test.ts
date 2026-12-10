/**
 * A host call whose answer did not come back in time, while the link stayed up, is a slow host, never
 * "Walnut lost <host>" (src/core/hosts/host-exec-target.ts hostLostError). 2026-12-10: clouddev at load
 * 110 on 48 cores answered held job reads 2 to 8 s after their wait; 36 an hour came back "Walnut lost
 * clouddev while it answered", a warn line each, and the log-spike alarm rang.
 *
 * The ratchet keeps it one rule: every "Walnut lost" message of src/ is made by hostLostError, so a new
 * host call cannot call its own timeout a lost host.
 */
import { describe, it, expect, afterEach } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { hostLostError, HostExecError } from '../../../src/core/hosts/host-exec-target.js'
import { ask } from '../../../src/core/hosts/host-exec.js'
import { markLinkFailure } from '../../../src/providers/link-failure.js'
import { markServerStopping, resetServerStopping } from '../../../src/core/server-stopping.js'

afterEach(() => resetServerStopping())

const timedOut = () => markLinkFailure(new Error('daemon command timeout: exec.read (12000ms) [traceId=ab12cd34]'), 'no-answer')
const closed = () => markLinkFailure(new Error('daemon command lost: exec.read: connection closed'), 'lost')

describe('hostLostError', () => {
  it('a send whose answer ran out of time on a live link: a slow host, answerLate, still host_offline', () => {
    const e = hostLostError('clouddev', timedOut(), { linked: true })
    expect(e).toBeInstanceOf(HostExecError)
    expect(e).toMatchObject({ status: 503, code: 'host_offline', data: { answerLate: true } })
    expect(e.message).toBe('Walnut got no answer in time from clouddev (daemon command timeout: exec.read (12000ms) [traceId=ab12cd34]), though the link to it is up.')
    expect(e.message).not.toMatch(/lost/)
  })

  it('a timeout with the link not seen up (or not known) claims no live link and is no late answer', () => {
    for (const linked of [false, undefined]) {
      const e = hostLostError('clouddev', timedOut(), { linked })
      expect(e.message).toBe('Walnut got no answer in time from clouddev (daemon command timeout: exec.read (12000ms) [traceId=ab12cd34]).')
      expect(e.data.answerLate).toBeUndefined()
    }
  })

  it('a link that closed under the call: Walnut lost the host, as before, with no answerLate', () => {
    const e = hostLostError('clouddev', closed())
    expect(e).toMatchObject({ status: 503, code: 'host_offline', data: {} })
    expect(e.message).toBe('Walnut lost clouddev while it answered (daemon command lost: exec.read: connection closed).')
    // An error no link tagged (a plain throw) is told as before too.
    expect(hostLostError('clouddev', new Error('boom')).message).toBe('Walnut lost clouddev while it answered (boom).')
  })

  it('keeps the caller\'s words and data either way', () => {
    const data = { callId: 'mc-1', mayHaveStarted: true }
    expect(hostLostError('devbox', timedOut(), { data, linked: true, tail: '; the request may have been sent.' })).toMatchObject({ data: { ...data, answerLate: true } })
    expect(hostLostError('devbox', timedOut(), { linked: true, tail: '; the request may have been sent.' }).message).toMatch(/the link to it is up; the request may have been sent\.$/)
    expect(hostLostError('a host', closed(), { during: 'during the copy (part 2 of 5)', tail: '. Nothing changed there. Copy it again.' }).message)
      .toBe('Walnut lost a host during the copy (part 2 of 5) (daemon command lost: exec.read: connection closed). Nothing changed there. Copy it again.')
    expect(hostLostError('a host', timedOut(), { during: 'during the copy (part 2 of 5)' }).message).toMatch(/^Walnut got no answer in time from a host during the copy \(part 2 of 5\) \(/)
  })

  it('during the server\'s own stop it is the stop, slow or lost, and never a late answer the log would count', () => {
    markServerStopping()
    const slow = hostLostError('clouddev', timedOut(), { linked: true })
    expect(slow).toMatchObject({ code: 'server_restarting' })
    expect(slow.data.answerLate).toBeUndefined()
    expect(hostLostError('clouddev', closed())).toMatchObject({ code: 'server_restarting' })
  })

  it('ask(): a read the host answers too late on a link still up is a slow host; a closed link is a lost one', async () => {
    // A link that heard its host while the call waited (a pong, another answer) vs one that heard nothing.
    const conn = (err: Error, { connected = true, hears = true } = {}) => {
      const c = { connected, heardBytes: 1_000, send: async () => { if (hears) c.heardBytes += 64; throw err } }
      return c as unknown as Parameters<typeof ask>[0]
    }
    await expect(ask(conn(timedOut()), 'clouddev-test-host', 'exec.read', {}, 1_000)).rejects.toMatchObject({ code: 'host_offline', data: { answerLate: true } })
    // Not linked any more, or linked by its own word but silent (a half-open socket): no late answer, no "link is up".
    for (const o of [{ connected: false }, { hears: false }]) {
      const down = await ask(conn(timedOut(), o), 'clouddev-test-host', 'exec.read', {}, 1_000).catch((e: unknown) => e as HostExecError)
      expect(down.data.answerLate, JSON.stringify(o)).toBeUndefined()
      expect(down.message).not.toMatch(/link to it is up/)
    }
    // A link that counts nothing heard (a door link, whose `connected` is always true) cannot tell.
    const door = { connected: true, send: async () => { throw timedOut() } } as unknown as Parameters<typeof ask>[0]
    expect((await ask(door, 'clouddev-test-host', 'exec.read', {}, 1_000).catch((e: unknown) => e as HostExecError)).data.answerLate).toBeUndefined()
    const lost = await ask(conn(closed()), 'clouddev-test-host', 'exec.read', {}, 1_000).catch((e: unknown) => e as HostExecError)
    expect(lost).toMatchObject({ code: 'host_offline' })
    expect(lost.data.answerLate).toBeUndefined()
  })
})

describe('every "Walnut lost" of src/ is made by hostLostError', () => {
  const ROOT = path.resolve(__dirname, '../../..')
  const walk = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
    const p = path.join(dir, d.name)
    return d.isDirectory() ? walk(p) : /\.tsx?$/.test(d.name) ? [p] : []
  })
  // A message, not a comment: inside a string or template, on a line that is not a comment.
  const MESSAGE = /^(?!\s*(?:\*|\/\/)).*['"`][^'"`]*Walnut lost\b/

  it('no other file words a host call\'s failure as a lost host', () => {
    const offenders: string[] = []
    let files = 0
    for (const f of walk(path.join(ROOT, 'src'))) {
      files++
      if (f.endsWith(path.join('core', 'hosts', 'host-exec-target.ts'))) continue
      fs.readFileSync(f, 'utf8').split('\n').forEach((line, i) => { if (MESSAGE.test(line)) offenders.push(`${path.relative(ROOT, f)}:${i + 1}`) })
    }
    expect(files, 'the walk still finds the sources').toBeGreaterThan(500)
    expect(offenders, 'use hostLostError(host, err, { during, tail, data }) so a slow host is not called lost').toEqual([])
  })

  it('the pattern sees a message and skips a comment', () => {
    expect(MESSAGE.test('    throw hostAwayError(`Walnut lost ${host} while it answered (${why}).`)')).toBe(true)
    expect(MESSAGE.test(" * came back \"Walnut lost clouddev while it answered\", 34 in 7 deploys")).toBe(false)
    expect(MESSAGE.test('  // Walnut lost the host: told once')).toBe(false)
  })
})
