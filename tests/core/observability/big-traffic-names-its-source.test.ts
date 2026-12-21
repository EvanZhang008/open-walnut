/**
 * The two meters that could not name a source on 2026-12-10, when the Mac server's memory peaks
 * came with 304 MB of one host's `session-call` stream data in 20 minutes and a GET /api/tasks of
 * 53 MB every few minutes whose log line said nothing of its caller:
 * - every answer of a host call is noted on the `host-call` wire by host and route;
 * - a GET answer of BIG_ANSWER_BYTES or more names its caller (user agent, address, Walnut headers).
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { noteWireText, wireTextTop } from '../../../src/core/observability/wire-text.js'
import { BIG_ANSWER_BYTES } from '../../../src/web/middleware/request-logger.js'

const SRC = path.join(__dirname, '../../../src')

describe('big traffic names its source', () => {
  it('the host-call wire is a wire of its own, by host and route', () => {
    noteWireText('host-call', 'devbox /host/history', 5 * 1048576)
    expect(wireTextTop(50).find((r) => r.wire === 'host-call' && r.label === 'devbox /host/history')?.mb).toBe(5)
  })

  it('every host call over a stream notes its answer on the host-call wire', () => {
    const src = fs.readFileSync(path.join(SRC, 'core/session-channel/leader-links.ts'), 'utf8')
    // The function's own text, to its closing brace, whatever its length.
    const from = src.indexOf('export async function requestOverStream(')
    expect(from).toBeGreaterThan(0)
    const body = src.slice(from, src.indexOf('\n}\n', from))
    expect(body).toMatch(/noteWireText\('host-call', `\$\{hostKey\} \$\{route/)
    // A session call is labelled by the member it calls, not only the route every member shares.
    expect(body).toMatch(/const member = /)
  })

  it('a big GET answer logs its caller', () => {
    expect(BIG_ANSWER_BYTES).toBeLessThanOrEqual(16 * 1024 * 1024)
    const src = fs.readFileSync(path.join(SRC, 'web/middleware/request-logger.ts'), 'utf8')
    const at = src.indexOf('meta.respBytes >= BIG_ANSWER_BYTES')
    expect(at).toBeGreaterThan(0)
    expect(src.slice(at, at + 600)).toMatch(/meta\.ua = /)
    expect(src.slice(at, at + 600)).toMatch(/meta\.from = /)
  })
})
