/**
 * A MEMORY.md an older Walnut let grow, whose kept lines alone pass the limit (2026-12-11 review: a
 * lead's 19,464-character file held 6,185 characters of lines Walnut keeps, so every rewrite came back
 * over the limit and every write was refused, every turn). The rules (sessions/agent-memory.ts
 * fitAgentMemory): a replace that leaves it shorter lands; kept lines past half the limit move word for
 * word to from-the-user.md (moveOverflow); the ask stops asking to shrink a file over only by kept lines.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-agent-memory-overflow'))

import express from 'express'
import request from 'supertest'
import { WALNUT_HOME } from '../../../src/constants.js'
import { changeNodeMemory, readNodeMemory } from '../../../src/core/artifacts/node-memory.js'
import { notesDirOf } from '../../../src/core/artifacts/paths.js'
import { guardOf, KEPT_HEADING } from '../../../src/core/sessions/agent-memory-keep.js'
import {
  AGENT_MEMORY_MAX_CHARS, AgentMemoryTooLongError, FROM_THE_USER_FILE, MOVED_POINTER, agentMemoryAfterCompaction, agentMemoryPrompt,
  applyAgentMemoryAnswer, fitAgentMemory, ownChars,
} from '../../../src/core/sessions/agent-memory.js'
import { checkOwnNote, MemoryFolderError } from '../../../src/core/sessions/memory-folder.js'
import { addTask, updateTaskRaw } from '../../../src/core/task-manager.js'
import { agentMemoryV1Router } from '../../../src/web/routes/agent-memory-v1.js'
import { errorHandler } from '../../../src/web/middleware/error-handler.js'

const NOW = '2026-12-11T09:00:00.000Z'
const HALF = AGENT_MEMORY_MAX_CHARS / 2

/** Lines of `make(i)` whose characters with their line breaks sum to exactly `total`, the last one padded. */
function linesOf(total: number, make: (i: number) => string): string[] {
  const out: string[] = []
  let used = 0
  for (let i = 0; ; i++) {
    const line = make(i)
    if (used + line.length + 1 + 40 > total) {
      // The last line fills what is left (at least 41 characters, so its head still says whose it is).
      out.push(`${line.slice(0, line.indexOf(':') + 2)}${'.'.repeat(total)}`.slice(0, total - used - 1))
      return out
    }
    out.push(line)
    used += line.length + 1
  }
}

const keptChars = (text: string) => text.split('\n').filter((l) => l !== MOVED_POINTER && !l.startsWith('#') && guardOf(l)).reduce((n, l) => n + l.length + 1, 0)
const keptLines = (text: string) => text.split('\n').filter((l) => l !== MOVED_POINTER && !l.startsWith('#') && guardOf(l))

/** The real shape: 19,464 characters, 6,185 of them kept lines (another's entries and the user's words). */
function realShape(): { text: string; kept: string[] } {
  const kept = linesOf(6_185, (i) => (i % 3 === 2
    ? `- The user said: "keep release notes in the doc, number ${i}, and ask before any change to the plan"`
    : `- 2026-11-${String(1 + (i % 28)).padStart(2, '0')} (by the Garden VP): part ${i} of the lagoon work is owned by the acme team`))
  const own = linesOf(19_464 - 6_185 + 1, (i) => `- step ${i}: the lagoon build ran its checks and moved on to the next stage`)
  const text = [...own, ...kept].join('\n')
  return { text, kept }
}

describe('a file whose kept lines alone pass the limit', () => {
  const { text: shape, kept } = realShape()

  it('is built as the real one was', () => {
    expect(shape.length).toBe(19_464)
    expect(keptChars(shape)).toBe(6_185)
  })

  it('an entry is refused, saying a shorter replace always lands', () => {
    let err: unknown
    try { fitAgentMemory(shape, 'one more', 'append', NOW) } catch (e) { err = e }
    expect(err).toBeInstanceOf(AgentMemoryTooLongError)
    expect((err as AgentMemoryTooLongError).overBefore).toBe(19_464)
    expect((err as Error).message).toContain(`is 19464 characters, over its ${AGENT_MEMORY_MAX_CHARS} limit (an older Walnut allowed more), so no entry can be added until it is under`)
    expect((err as Error).message).toContain('A replace that leaves it shorter than now always lands.')
    // The turn-end answer refused the same way: the next ask says what lands, not "give it again, shorter".
    const refused = applyAgentMemoryAnswer({ text: shape, at: NOW }, { mode: 'append', content: 'one more' }, undefined, NOW)
    expect(refused.outcome).toBe('refused')
    const ask = agentMemoryPrompt(refused.memory!, 'Garden lead')
    expect(ask).toContain('Your last answer was NOT written: while the file is over the limit, only a replace that leaves it shorter lands.')
    expect(ask).not.toContain('Give it again, shorter')
  })

  it('a rewrite to the overview lands under the limit, and every kept line is in the file or moved, word for word and in order', () => {
    const overview = linesOf(1_800, (i) => `- part ${i}: owned by the acme team, stands at review`).join('\n')
    const f = fitAgentMemory(shape, overview, 'replace', NOW)
    expect(f.text.length).toBeLessThanOrEqual(AGENT_MEMORY_MAX_CHARS)
    expect(f.text).toContain(KEPT_HEADING)
    expect(f.text.split('\n').filter((l) => l === MOVED_POINTER)).toHaveLength(1)
    expect(f.moved.length).toBeGreaterThan(0)
    // No word of the user's is lost: what stayed, then what moved, is every kept line in its order.
    expect([...keptLines(f.text), ...f.moved]).toEqual(kept)
  })

  it('a replace with nothing shorter still lands (the move makes it shorter); one that is not shorter is refused', () => {
    const same = fitAgentMemory(shape, shape, 'replace', NOW)
    expect(same.text.length).toBeLessThan(shape.length)
    expect(same.text.length).toBeGreaterThan(AGENT_MEMORY_MAX_CHARS)
    expect([...keptLines(same.text), ...same.moved]).toEqual(kept)
    // Its own text is still long, so the next ask asks to shrink it.
    expect(agentMemoryPrompt({ text: same.text, at: NOW }, 'Garden lead')).toContain('so no entry can be added: answer with replace')
    // Writing the same again moves nothing more and is not shorter: refused, the file kept.
    expect(() => fitAgentMemory(same.text, same.text, 'replace', NOW)).toThrow(AgentMemoryTooLongError)
    // A step shorter, still over: lands.
    const step = same.text.split('\n').slice(40).join('\n')
    expect(fitAgentMemory(same.text, step, 'replace', NOW).text.length).toBeLessThan(same.text.length)
  })

  it('the turn-end answer lands too, carrying the lines to move', () => {
    const out = applyAgentMemoryAnswer({ text: shape, at: NOW }, { mode: 'replace', content: '# Garden\n- two parts, both with the acme team' }, NOW, NOW)
    expect(out.outcome).toBe('written')
    expect(out.memory!.text.length).toBeLessThanOrEqual(AGENT_MEMORY_MAX_CHARS)
    expect([...keptLines(out.memory!.text), ...out.memory!.move_out!]).toEqual(kept)
  })

  it('over only by kept lines (its own text within its half), the ask no longer asks to shrink, and the next entry lands', () => {
    const own = linesOf(2_000, (i) => `- part ${i}: owned by the acme team`)
    const file = [...own, ...kept].join('\n')
    expect(file.length).toBeGreaterThan(AGENT_MEMORY_MAX_CHARS)
    expect(ownChars(file)).toBeLessThanOrEqual(HALF)
    const ask = agentMemoryPrompt({ text: file, at: NOW }, 'Garden lead')
    expect(ask).toContain('only by the lines Walnut keeps')
    expect(ask).toContain('you are not asked to shorten it')
    expect(ask).not.toContain('answer with replace and the whole file rewritten')
    const f = fitAgentMemory(file, 'the lagoon review is done', 'append', NOW)
    expect(f.text.length).toBeLessThanOrEqual(AGENT_MEMORY_MAX_CHARS)
    expect(f.text).toContain('- 2026-12-11: the lagoon review is done')
    expect([...keptLines(f.text), ...f.moved]).toEqual(kept)
  })

  it('kept lines within half the limit never move: a long own text is the writer\'s to shorten', () => {
    const few = kept.slice(0, 5)
    const file = [...linesOf(9_000, (i) => `- step ${i}: the lagoon build ran`), ...few].join('\n')
    const f = fitAgentMemory(file, file.slice(0, 8_000), 'replace', NOW)
    expect(f.moved).toEqual([])
    expect(keptLines(f.text)).toEqual(few)
  })
})

const app = () => {
  const a = express()
  a.use(express.json({ limit: '1mb' }))
  a.use('/api/v1', agentMemoryV1Router)
  a.use(errorHandler)
  return a
}

describe('the move, on disk', () => {
  let lead: { id: string }
  beforeAll(async () => {
    await fs.rm(WALNUT_HOME, { recursive: true, force: true })
    await fs.mkdir(WALNUT_HOME, { recursive: true })
    lead = (await addTask({ title: 'Garden lead', project: 'Garden' })).task
    await updateTaskRaw(lead.id, { org_role: 'lead', phase: 'IN_PROGRESS' } as never)
  })
  afterAll(async () => {
    await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  })

  it('the route lands a rewrite of the real shape, moves the kept lines to their file, and the readback names it', async () => {
    const { text: shape, kept } = realShape()
    await changeNodeMemory(lead.id, () => ({ text: shape, at: NOW }))
    const put = await request(app()).put(`/api/v1/tasks/${lead.id}/agent-memory`).send({ mode: 'replace', content: '# Garden\n- two parts, both with the acme team' })
    expect(put.status).toBe(200)
    expect(put.body.moved).toBeGreaterThan(0)
    expect(put.body.chars).toBeLessThanOrEqual(AGENT_MEMORY_MAX_CHARS)
    const mem = (await readNodeMemory(lead.id))!
    expect(mem.moved).toMatchObject({ lines: put.body.moved })
    expect(mem.text).toContain(MOVED_POINTER)
    const moved = await fs.readFile(path.join(notesDirOf(lead.id), FROM_THE_USER_FILE), 'utf-8')
    // Word for word and in order, after its heading.
    const movedLines = kept.slice(kept.length - put.body.moved)
    expect(moved).toContain(movedLines.join('\n'))
    expect([...keptLines(mem.text), ...movedLines]).toEqual(kept)
    const back = agentMemoryAfterCompaction({ title: 'Garden lead' }, mem)
    expect(back).toContain(`Walnut moved ${put.body.moved} kept lines this file had no room for`)
    expect(back).toContain(`agent_memory_read {"file":"${FROM_THE_USER_FILE}"}`)

    // A second move only adds to the file: what it held stays as it was.
    const second = linesOf(3_500, (i) => `- 2026-12-${String(1 + (i % 9)).padStart(2, '0')} (by the user): the lagoon gate ${i} stays closed on Sundays`)
    await changeNodeMemory(lead.id, (cur) => ({ ...cur!, text: `${cur!.text}\n${second.join('\n')}`, at: NOW }))
    const cur = (await readNodeMemory(lead.id))!
    const again = await request(app()).put(`/api/v1/tasks/${lead.id}/agent-memory`).send({ mode: 'replace', content: cur.text })
    expect(again.status).toBe(200)
    expect(again.body.moved).toBeGreaterThan(0)
    const after = await fs.readFile(path.join(notesDirOf(lead.id), FROM_THE_USER_FILE), 'utf-8')
    expect(after.startsWith(moved)).toBe(true)
    expect((await readNodeMemory(lead.id))!.moved!.lines).toBe(put.body.moved + again.body.moved)
    expect((await readNodeMemory(lead.id))!.text.split('\n').filter((l) => l === MOVED_POINTER)).toHaveLength(1)
  })

  it('a node never writes or removes the moved lines\' file', () => {
    expect(() => checkOwnNote(lead.id, FROM_THE_USER_FILE, '')).toThrow(MemoryFolderError)
    expect(() => checkOwnNote(lead.id, FROM_THE_USER_FILE, 'mine now')).toThrow(/Walnut's own file/)
  })
})
