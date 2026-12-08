/**
 * Every reader error that says its host is not answering is an outage for the session control
 * relay, not a relay fault.
 *
 * 2026-12-08: the phone opened a session on clouddev while clouddev was away. The read was
 * host-judged (host-history-reads.ts), so it failed with HistoryReadFailedError(unreachable), not
 * RemoteReadError; the relay checked RemoteReadError alone, logged "session control relay failed"
 * at error, and Walnut Health raised "Background errors keep happening".
 *
 * Mocked: the transcript relay (it throws the reader's error). Real: the control relay and its log.
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const thrown = vi.hoisted(() => ({ err: null as unknown }))
vi.mock('../../../src/web/routes/session-transcript-relay.js', () => ({
  handlePrimaryTranscriptRelay: async () => { throw thrown.err },
}))

import { handleSessionControlRelay } from '../../../src/core/sessions/session-controls.js'
import { HistoryReadFailedError } from '../../../src/core/session-history.js'
import { RemoteReadError, saysHostAway } from '../../../src/core/hosts/remote-read-error.js'
import { log } from '../../../src/logging/index.js'

const SID = '7c2f4e1a-9b3d-4c5e-8f6a-1d2e3f4a5b6c'
let warn: ReturnType<typeof vi.spyOn>
let error: ReturnType<typeof vi.spyOn>
beforeEach(() => { warn = vi.spyOn(log.session, 'warn'); error = vi.spyOn(log.session, 'error') })
afterEach(() => vi.restoreAllMocks())
const relayErrors = () => error.mock.calls.filter(([m]) => m === 'session control relay failed')
const relayWarns = () => warn.mock.calls.filter(([m]) => m === 'session control relay: the host did not answer a read')

describe('the control relay over a read whose host is away', () => {
  it('a host-judged read (HistoryReadFailedError, unreachable): unavailable, at warn, no error', async () => {
    thrown.err = new HistoryReadFailedError('the host devbox does not answer reads now', true)
    expect(await handleSessionControlRelay('transcript', SID, {})).toMatchObject({ ok: false, errorKind: 'unavailable' })
    expect(relayErrors()).toHaveLength(0)
    expect(relayWarns()[0]?.[1]).toMatchObject({ action: 'transcript', error: 'the host devbox does not answer reads now' })
  })

  it('a read that failed for itself stays an error', async () => {
    thrown.err = new HistoryReadFailedError('the transcript could not be parsed')
    expect(await handleSessionControlRelay('transcript', SID, {})).toMatchObject({ ok: false, errorKind: 'internal' })
    expect(relayErrors()).toHaveLength(1)
  })

  it('both reader errors that carry the flag say the host is away; without it they do not', () => {
    expect(saysHostAway(new HistoryReadFailedError('x', true))).toBe(true)
    expect(saysHostAway(new RemoteReadError('m', 'devbox', 'd', true))).toBe(true)
    expect(saysHostAway(new HistoryReadFailedError('x'))).toBe(false)
    expect(saysHostAway(new RemoteReadError('m', 'devbox', 'd', false))).toBe(false)
    expect(saysHostAway(null)).toBe(false)
  })

  // Class guard: a caller that tests one reader error type for `.unreachable` misses the others.
  it('class guard: no source tests `.unreachable` of one reader error type; they ask saysHostAway', () => {
    const root = path.join(__dirname, '../../../src')
    const offenders: string[] = []
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name)
        if (e.isDirectory()) walk(p)
        else if (p.endsWith('.ts') && /instanceof (RemoteReadError|HistoryReadFailedError)\s*&&\s*\w+\.unreachable/.test(fs.readFileSync(p, 'utf8'))) offenders.push(path.relative(root, p))
      }
    }
    walk(root)
    expect(offenders).toEqual([])
  })
})
