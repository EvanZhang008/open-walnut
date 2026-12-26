/**
 * The codes this host's own Walnut server logs when it does not deliver a message or an answer while
 * the leader is away (src/replica/not-delivered-why.ts): a closed list, each code given somewhere.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { NOT_DELIVERED_WHY } from '../../src/replica/not-delivered-why.js'

describe('the list is closed', () => {
  const read = (f: string) => fs.readFileSync(path.resolve(import.meta.dirname, '../../src/replica', f), 'utf8')
  const code = (read('away-sends.ts') + read('away-replies.ts')).replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')

  it('every code is given by the code, says what it means, and is no more than a code', () => {
    for (const [k, what] of Object.entries(NOT_DELIVERED_WHY)) {
      expect(k).toMatch(/^[a-z]+(_[a-z]+)+$/)
      expect(code, `${k}: a listed code nothing gives any more, drop it`).toContain(`'${k}'`)
      expect(what, k).toMatch(/\w+ \w+ \w+/)
    }
  })

  it('no hold is made without one', () => {
    // hold(w, sid, b, mid, <code>): a code written out, the code resolveTarget gave, or the one handed on.
    const given = [...code.matchAll(/\bhold\(w, sid, b, [^\n]*?, ('\w+'|target\.code|why)(?:, true)?\)/g)].map((m) => m[1]!)
    expect(given).toHaveLength([...code.matchAll(/(?<!function )\bhold\(w,/g)].length)
    for (const g of given.filter((x) => x.startsWith('\''))) expect(NOT_DELIVERED_WHY).toHaveProperty(g.slice(1, -1))
  })
})
