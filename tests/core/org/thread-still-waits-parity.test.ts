/**
 * The server's side of the shared still-waits cases (tests/fixtures/thread-still-waits/cases.json):
 * which messages the threads route marks `result_since` (still-waits.ts withResultSince, judged on the
 * whole thread) and what each then tells him (toldWaits). The phone reads the same marks from the
 * same file (ios-native/WalnutTests/OrgThreadResultSinceTests.swift), so a change to the server's
 * rule that moves a verdict fails here until the shared file says it, and there until the phone
 * reads it the same way. Fails when a case's marks or told verdicts differ from the server's.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { resultSinceIds, toldWaits, withResultSince } from '../../../src/core/org/still-waits.js'

interface Case { name: string; thread: Parameters<typeof withResultSince>[0]; marked: string[]; told: boolean[] }
const file = path.resolve(import.meta.dirname, '../../fixtures/thread-still-waits/cases.json')
const cases = (JSON.parse(fs.readFileSync(file, 'utf8')) as { cases: Case[] }).cases

describe('the shared still-waits cases, as the server judges them', () => {
  it('has the cases the phone reads', () => {
    expect(cases.length).toBeGreaterThanOrEqual(4)
    expect(cases.some((c) => c.marked.length > 0)).toBe(true)
    expect(cases.some((c) => c.told.includes(true))).toBe(true)
  })
  for (const c of cases) {
    it(c.name, () => {
      // The store never holds the mark: the cases are threads as the record has them.
      expect(c.thread.messages.some((m) => 'result_since' in m)).toBe(false)
      expect([...resultSinceIds(c.thread)].sort()).toEqual([...c.marked].sort())
      const sent = withResultSince(c.thread)
      expect(sent.messages.map((m) => toldWaits(sent, m))).toEqual(c.told)
    })
  }
})
