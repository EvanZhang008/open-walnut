/**
 * Guard: the reply card files stay under 500 lines (the repo's file size rule). 2026-12-02 review:
 * src/core/org/reply-card.ts reached 502; the check before a turn's end's held lines moved to
 * reply-card-held.ts. A file past it moves a part of its own out, never squeezes lines.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ORG = path.resolve(__dirname, '../../../src/core/org')

describe('the reply card files stay under 500 lines', () => {
  it('each reply-card*.ts file is at most 500 lines', () => {
    const over = fs.readdirSync(ORG).filter((f) => /^reply-card.*\.ts$/.test(f))
      .map((f) => ({ f, n: fs.readFileSync(path.join(ORG, f), 'utf8').split('\n').length - 1 }))
      .filter((x) => x.n > 500).map((x) => `${x.f}: ${x.n}`)
    expect(over).toEqual([])
  })
})
