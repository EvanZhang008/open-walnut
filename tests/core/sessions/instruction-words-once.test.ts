/**
 * Comparing two versions of a prompt asks for every line beside every other: each line is split into
 * its words once, not once per pair (src/core/sessions/instruction-diff.ts tokens).
 */
import { expect, it } from 'vitest'
import { sameRule, tokenSplitsForTest } from '../../../src/core/sessions/instruction-diff.js'

const lines = (tag: string) => Array.from({ length: 40 }, (_, i) => `${tag} line ${i}: subject${i} keeps preference${i} beside example${i}`)

it('splits each line once however many lines it is compared with', () => {
  const [was, now] = [lines('before'), lines('after')]
  const from = tokenSplitsForTest()
  let same = 0
  for (const a of was) for (const b of now) if (sameRule(a, b)) same++
  expect(tokenSplitsForTest() - from).toBe(80)
  expect(same).toBe(40)
})

it('more lines than it keeps still compare right', () => {
  for (let i = 0; i < 1500; i++) sameRule(`one off line ${i} here`, `other text ${i} there`)
  const [was, now] = [lines('before'), lines('after')]
  expect(was.every((a, i) => sameRule(a, now[i]!))).toBe(true)
  expect(sameRule(was[0]!, now[1]!)).toBe(false)
})
