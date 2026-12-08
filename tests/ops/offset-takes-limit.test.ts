/**
 * The class: an op that reads on by `offset` refuses `limit`, the argument every agent pairs with
 * it (its own file reader pages by offset and limit). 2026-12-08, 22:15 UTC: a subagent read the
 * walnut skill in a shell loop of `skill_read {"dirName":"walnut","offset":N,"limit":12000}`; all
 * 16 calls were refused as invalid arguments and skill_read rang "Agents often call a tool wrong"
 * at 80 %. Transcripts of the 30 days before held the same refusal for skill_read (56),
 * host_exec_read (10) and task_history (19, before it took limit).
 *
 * Guard: every op whose input has `offset` also takes `limit`; a new paging op fails here until it
 * does. That `limit` is honoured is pinned in tests/mcp/answer-policy.test.ts (documents) and below
 * (host_exec_read's log window).
 */
import { describe, it, expect } from 'vitest'
import { listOps, parseOpArgs, getOp } from '../../src/ops/index.js'
import { SHOWN_AFTER_BYTES, shownReadBytes } from '../../src/core/hosts/host-exec-jobs.js'

describe('an op that pages by offset takes limit too', () => {
  const paging = listOps({ includeDeprecated: true })
    .filter((op) => 'offset' in ((op as { input?: Record<string, unknown> }).input ?? {}))

  it('every op with an offset accepts a limit', () => {
    expect(paging.length).toBeGreaterThanOrEqual(10)
    const without = paging.filter((op) => !('limit' in ((op as { input?: Record<string, unknown> }).input ?? {}))).map((op) => op.name)
    expect(without).toEqual([])
  })

  it('the refused call of 2026-12-08 now parses', () => {
    const op = getOp('skill_read')!
    const parsed = parseOpArgs(op, { dirName: 'walnut', offset: 12_000, limit: 12_000 })
    expect(parsed.ok, parsed.ok ? '' : JSON.stringify(parsed)).toBe(true)
  })

  it('host_exec_read asks its host for no more than the limit after an offset, in whole lines', () => {
    // From an offset: the window after it, never longer than an agent's cut answer shows.
    expect(shownReadBytes(6_000, 500)).toEqual({ afterBytes: 500 })
    expect(shownReadBytes(6_000, 10 * SHOWN_AFTER_BYTES)).toEqual({ afterBytes: SHOWN_AFTER_BYTES })
    expect(shownReadBytes(undefined, 500)).toEqual({ afterBytes: 500 })
    expect(shownReadBytes(undefined, undefined)).toEqual({})
    // A tail read never sends it as the host's window (maxBytes): a short tail would start inside a line.
    const fs = require('node:fs') as typeof import('node:fs')
    const path = require('node:path') as typeof import('node:path')
    const jobs = fs.readFileSync(path.join(__dirname, '../../src/core/hosts/host-exec-jobs.ts'), 'utf8')
    expect(jobs).not.toMatch(/maxBytes:\s*[^,}]*limit/)
  })
})
