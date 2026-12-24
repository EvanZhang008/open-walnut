/**
 * The 2026-12-15 audit of the reflection (src/core/org/reflection/): a node shortened its guidance itself and seven
 * limits left with no record of them; the step check still held dev work said without an "in", split onto several dev
 * clusters, or beside a sentence that asks him before beta, gamma or prod.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-reflection-audit20'))

import { WALNUT_HOME } from '../../../src/constants.js'
import type { Task } from '../../../src/core/types.js'
import { guidanceFileOf, readGuidance, renderGuidance } from '../../../src/core/org/reflection/records.js'
import { readReflectionState, updateReflectionState } from '../../../src/core/org/reflection/state.js'
import { markGuidanceSeen, tellLostGuidance } from '../../../src/core/org/reflection/guidance-lost.js'

const NOW = Date.parse('2026-12-15T08:00:00Z')
const vp = { id: 'vp-marina', title: 'Marina VP', project: 'Marina', org_role: 'lead', phase: 'IN_PROGRESS', session_id: 'sess-vp' } as Task

beforeEach(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
})

describe('a line of the user\'s own whose limit a rewrite outside the reflection dropped', () => {
  // Invented lines: one with a limit, two plain ones.
  // Test data: "when explaining a mechanism, never use pronouns or bare ids; name each part".
  const LIMIT = '\u8bb2\u673a\u5236\u65f6\u4e0d\u7528\u4ee3\u8bcd\u6216\u88f8 id\uff0c\u7ec4\u4ef6\u5199\u540d\u5b57\u3002'
  const PLAIN = 'Rewrite a card so it reads alone, the recommendation first.'
  const OTHER = 'Check a status at its source before you report it.'
  const write = async (lines: string[]) => {
    await fs.mkdir(path.dirname(guidanceFileOf(vp.id)), { recursive: true })
    // The limit is the user's own line (no source note); the others are the reflection's.
    await fs.writeFile(guidanceFileOf(vp.id), renderGuidance('Marina VP', lines.map((text) => (text === LIMIT ? { text } : { text, from: 'x', date: '2026-12-14' }))))
  }
  const sentTo = () => { const sent: string[] = []; return { sent, send: async (_t: Task, text: string) => { sent.push(text); return true } } }

  it('is put back word for word once and the node told so; removed again, it stays out', async () => {
    await write([LIMIT, PLAIN, OTHER])
    await updateReflectionState(vp.id, () => {}, NOW)
    await markGuidanceSeen(vp.id, NOW)
    await write([PLAIN, OTHER])
    const { sent, send } = sentTo()
    expect(await tellLostGuidance(vp, { send }, NOW + 60_000)).toBe(true)
    expect((await readGuidance(vp.id)).map((l) => l.text)).toContain(LIMIT)
    expect(sent[0]).toContain('Walnut put it back')
    expect(sent[0]).toContain(`- ${LIMIT}`)
    expect(sent[0]).toContain('His words and rules never leave to make room')
    // Its record says so.
    const day = await fs.readFile(path.join(path.dirname(guidanceFileOf(vp.id)), 'reflections', '2026-12-15.md'), 'utf-8')
    expect(day).toContain('The user\'s lines put back: 1 guidance line')
    // Removed again: not put back, named as lost like any other sentence.
    await write([PLAIN, OTHER])
    sent.length = 0
    expect(await tellLostGuidance(vp, { send }, NOW + 120_000)).toBe(true)
    expect((await readGuidance(vp.id)).map((l) => l.text)).not.toContain(LIMIT)
    expect(sent[0]).not.toContain('Walnut put')
    expect(sent[0]).toContain(LIMIT.slice(0, 8))
    expect((await readReflectionState(vp.id, NOW)).limitsRestored).toHaveLength(1)
  })

  it('is not put back while its note cannot go (the node\'s switch off): the file stays as the node left it', async () => {
    await write([LIMIT, PLAIN])
    await updateReflectionState(vp.id, () => {}, NOW)
    await markGuidanceSeen(vp.id, NOW)
    await write([PLAIN])
    const { sent, send } = sentTo()
    expect(await tellLostGuidance(vp, { send, confirmSend: async () => 'duty_off' as never }, NOW + 60_000)).toBe(false)
    expect((await readGuidance(vp.id)).map((l) => l.text)).toEqual([PLAIN])
    expect(sent).toEqual([])
    expect((await readReflectionState(vp.id, NOW)).limitsRestored).toBeUndefined()
  })

  it('a put-back whose note did not go is said on the next pass', async () => {
    await write([LIMIT, PLAIN])
    await updateReflectionState(vp.id, () => {}, NOW)
    await markGuidanceSeen(vp.id, NOW)
    await write([PLAIN])
    expect(await tellLostGuidance(vp, { send: async () => false }, NOW + 60_000)).toBe(false)
    expect((await readGuidance(vp.id)).map((l) => l.text)).toContain(LIMIT)
    const { sent, send } = sentTo()
    expect(await tellLostGuidance(vp, { send }, NOW + 120_000)).toBe(true)
    expect(sent[0]).toContain(`- ${LIMIT}`)
    expect((await readReflectionState(vp.id, NOW)).limitsToTell).toBeUndefined()
  })

  it('a line moved into the node\'s ORG rules or kept by another line is never put back', async () => {
    await write([LIMIT, PLAIN])
    await updateReflectionState(vp.id, () => {}, NOW)
    await markGuidanceSeen(vp.id, NOW)
    // Test data: "explaining, never use pronouns; name the parts".
    await write([PLAIN, '\u8bb2\u673a\u5236\u522b\u7528\u4ee3\u8bcd\uff0c\u7ec4\u4ef6\u5199\u540d\u5b57\u3002'])
    const { send } = sentTo()
    await tellLostGuidance(vp, { send }, NOW + 60_000)
    expect((await readGuidance(vp.id)).map((l) => l.text)).not.toContain(LIMIT)
  })
})
