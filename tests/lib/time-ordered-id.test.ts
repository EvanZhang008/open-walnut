/**
 * Ids that begin with the time (src/lib/time-ordered-id.ts), and every client's op id made that way.
 *
 * 2026-12-22: the applied-ops ledger keyed 15,000 rows a day by random op ids, so each row took a page
 * of the table and one of its op id index for itself, about 90 KB of disk writes for 900 bytes, and
 * the prune as many again a month later.
 */
import { describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { timeHex, timeOrderedUuid } from '../../src/lib/time-ordered-id.js'
import { isCallId, messageIdOfCall, newCallId, writeOpId } from '../../src/lib/op-call-id.js'
import { mintOpId as replicaMint } from '../../src/replica/dispatch.js'
import { mintOpId as webMint } from '../../web/src/api/op-id.js'

const ROOT = path.resolve(import.meta.dirname, '../..')
/** The time an id begins with, in milliseconds. */
const timeOf = (id: string) => parseInt(id.replace(/^(op|oc)-/, '').slice(0, 12), 16)

describe('ids that begin with the time', () => {
  it('sort in the order they were made, and stay apart within one millisecond', () => {
    const at = Date.parse('2026-12-22T20:00:00.000Z')
    expect(timeHex(at)).toMatch(/^[0-9a-f]{12}$/)
    const times = [0, 1, at - 1, at, at + 1, at + 86_400_000 * 365 * 100]
    expect(times.map((t) => timeHex(t))).toEqual(times.map((t) => timeHex(t)).sort())
    const same = Array.from({ length: 1_000 }, () => timeOrderedUuid(randomUUID(), at))
    expect(new Set(same).size).toBe(1_000)
    for (const id of same) expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
    expect(timeOrderedUuid(randomUUID(), at) < timeOrderedUuid(randomUUID(), at + 1)).toBe(true)
  })

  it('a client\'s ids begin with now, and every server that reads one still takes it', () => {
    const before = Date.now()
    const call = newCallId()
    const ids = [webMint(), replicaMint(), call]
    const after = Date.now()
    for (const id of ids) {
      expect(timeOf(id)).toBeGreaterThanOrEqual(before)
      expect(timeOf(id)).toBeLessThanOrEqual(after)
      // web/middleware/op-id.ts, offline-host-core.ts and replica/ws-writes.ts.
      expect(id).toMatch(/^[A-Za-z0-9_-]{6,80}$/)
    }
    expect(isCallId(call)).toBe(true)
    expect(call).toMatch(/^oc-[0-9a-f]{32}$/)
    // A write of the call begins as the call does, and a message id made from either fits its rule.
    expect(writeOpId(call, 'POST', '/api/x', 1).startsWith(`${call}-`)).toBe(true)
    expect(messageIdOfCall(call)).toMatch(/^qm-[A-Za-z0-9-]{1,64}$/)
    expect(`qm-${webMint()}`).toMatch(/^qm-[A-Za-z0-9-]{1,64}$/)
    expect(new Set(Array.from({ length: 500 }, webMint)).size).toBe(500)
  })

  it('no code makes an op id or a call id that begins with anything but the time', () => {
    const files: string[] = []
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        if (e.isDirectory()) { if (e.name !== 'node_modules' && e.name !== 'dist') walk(path.join(dir, e.name)) }
        else if (/\.(ts|tsx|mts|js|mjs)$/.test(e.name)) files.push(path.join(dir, e.name))
      }
    }
    for (const dir of ['src', 'web/src']) walk(path.join(ROOT, dir))
    /** Made from something random: what a new id is told by (a class name or a sentence has none of these). */
    const RANDOM = /random|uuid|nanoid|crypto/i
    /** The time comes first: written out here, or by one of the two functions of time-ordered-id.ts. */
    const TIME_FIRST = /^\$\{(timeHex\(|Math\.floor\(deps\.now\(\)\)\.toString\(16\)|deps\.now\(\)\.toString\(36\)|timeOrderedUuid\()|timeOrderedUuid\(/
    /** Not a ledger key: the id of an entry in one session's own call log. */
    const OTHER = new Set(['src/core/sessions/op-call-log.ts'])
    const found: string[] = []
    let seen = 0
    for (const file of files) {
      const rel = path.relative(ROOT, file)
      if (OTHER.has(rel)) continue
      const text = fs.readFileSync(file, 'utf8')
      // `op-${...}`, 'op-' + ..., and `opId = ...` or `opId: ...`, whatever the id begins with.
      for (const m of text.matchAll(/(?:`(?:op|oc)-(?=\$\{)|['"](?:op|oc)-['"]\s*\+\s*|\bop_?[iI]d\s*[=:]\s*)([^\n]*)/g)) {
        const made = m[1]!.replace(/^.*?(?:\?\?|\? req\.opId :)\s*/, '').replace(/^`(?:op|oc)-/, '')
        if (!RANDOM.test(made)) continue
        seen++
        if (!TIME_FIRST.test(made)) found.push(`${rel}: ${m[0].slice(0, 140)}`)
      }
    }
    expect(seen).toBeGreaterThanOrEqual(5)
    expect(found, 'an op id keys a row of the applied-ops ledger: begin it with timeHex() (src/lib/time-ordered-id.ts)').toEqual([])
  })
})
