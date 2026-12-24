/**
 * The 2026-12-13 audit of the reflection (src/core/org/reflection/): the same held lessons were said in the day's record again at the next gate version,
 * one asking the node to write words it had in its ORG rules; and moments the day's budget left were judged 8 to 20
 * hours late, most of them fixed by then (that last part is in reflection-sends.test.ts).
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import fs from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-reflection-audit18'))

import { WALNUT_HOME } from '../../../src/constants.js'
import type { Task } from '../../../src/core/types.js'
import { holdLesson, wordsPlaced } from '../../../src/core/org/reflection/guidance-merge.js'
import { reflectionDayFileOf } from '../../../src/core/org/reflection/records.js'
import { localDate, updateReflectionState } from '../../../src/core/org/reflection/state.js'
import { GATE_VERSION, resetForGateVersion } from '../../../src/core/org/reflection/step-gate.js'

const NOW = Date.parse('2026-12-13T11:00:00Z')
const vp = { id: 'vp-marina', title: 'Marina VP', project: 'Marina', org_role: 'lead', phase: 'IN_PROGRESS', session_id: 'sess-vp' } as Task

beforeEach(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
})

describe('a held lesson said in the day\'s record', () => {
  const WHY = 'A dropped lesson was not taken up: the step check held it (production_write). The lesson: "Ship the pier fix yourself."'
  const notes = async () => (await fs.readFile(reflectionDayFileOf(vp.id, localDate(NOW)), 'utf-8').catch(() => '')).split(WHY).length - 1

  it('is said once for a lesson and its reason, a new gate version too; another reason is said', async () => {
    await holdLesson(vp, 'Marina VP', 'ship the pier fix yourself.', WHY, NOW)
    await holdLesson(vp, 'Marina VP', 'ship the pier fix yourself.', WHY, NOW + 60_000)
    await updateReflectionState(vp.id, (s) => { s.gateVersion = GATE_VERSION - 1 }, NOW)
    expect(await resetForGateVersion(vp.id, NOW + 120_000)).toBe(true)
    await holdLesson(vp, 'Marina VP', 'ship the pier fix yourself.', WHY, NOW + 180_000)
    expect(await notes()).toBe(1)
    await holdLesson(vp, 'Marina VP', 'ship the pier fix yourself.', `${WHY} Again.`, NOW + 240_000)
    expect(await notes()).toBe(2)
  })

  it('his words count as placed when a line holds them whole, or without a short lead-in', () => {
    const lines = ['When CRs come up, list each and tag the owner: "for every cr, list them and tag the owner". No time limit.']
    expect(wordsPlaced('for every cr, list them and tag the owner', lines)).toBe(true)
    expect(wordsPlaced('actually, for every cr, list them and tag the owner', lines)).toBe(true)
    expect(wordsPlaced('for every cr, list them, tag the owner and approve it', lines)).toBe(false)
  })
})
