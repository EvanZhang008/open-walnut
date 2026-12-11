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
// A crash between the moved lines' append and MEMORY.md's own write: the next write of a MEMORY.md fails once.
const crash = vi.hoisted(() => ({ next: false }))
vi.mock('../../../src/utils/fs.js', async (orig) => {
  const real = await orig<typeof import('../../../src/utils/fs.js')>()
  return {
    ...real,
    writeTextFile: ((file: string, ...rest: unknown[]) => {
      if (crash.next && file.endsWith('MEMORY.md')) { crash.next = false; return Promise.reject(new Error('the box went down')) }
      return (real.writeTextFile as (...a: unknown[]) => unknown)(file, ...rest)
    }) as typeof real.writeTextFile,
  }
})

import express from 'express'
import request from 'supertest'
import { WALNUT_HOME } from '../../../src/constants.js'
import { changeNodeMemory, readNodeMemory } from '../../../src/core/artifacts/node-memory.js'
import { notesDirOf } from '../../../src/core/artifacts/paths.js'
import { guardOf, KEPT_HEADING } from '../../../src/core/sessions/agent-memory-keep.js'
import {
  AGENT_MEMORY_MAX_CHARS, AgentMemoryTooLongError, FROM_THE_USER_FILE, MOVED_POINTER, agentMemoryAfterCompaction, agentMemoryPrompt,
  agentMemorySizes, applyAgentMemoryAnswer, fitAgentMemory, ownChars,
} from '../../../src/core/sessions/agent-memory.js'

/** A text's size as the limit reads it: Walnut's own pointer lines count in none. */
const sized = (text: string): number => agentMemorySizes(text).chars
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
    // Its own characters, what the kept lines hold (half the limit, the rest would move out) and the room left.
    const own = ownChars(shape) + 1 + '- 2026-12-11: one more'.length
    expect((err as AgentMemoryTooLongError).kept).toBe(HALF)
    expect((err as Error).message).toContain(`would be ${own + HALF} characters, over its ${AGENT_MEMORY_MAX_CHARS}-character limit (an older Walnut allowed more): your own text has ${own} characters, the lines Walnut keeps (another's, the user's words) take ${HALF}; keep your own under ${HALF}.`)
    expect((err as Error).message).toContain('A replace that leaves it shorter than now always lands.')
    // The turn-end answer refused the same way: the next ask names the same sizes, and that a shorter replace lands.
    const refused = applyAgentMemoryAnswer({ text: shape, at: NOW }, { mode: 'append', content: 'one more' }, undefined, NOW)
    expect(refused.outcome).toBe('refused')
    expect(refused.memory!.refused).toMatchObject({ chars: own + HALF, kept: HALF })
    const ask = agentMemoryPrompt(refused.memory!, 'Garden lead')
    expect(ask).toContain(`Your last answer (${own + HALF} characters) was NOT written: your own text has ${own} characters, the lines Walnut keeps (another's, the user's words) take ${HALF}; keep your own under ${HALF}. A replace that leaves the file shorter than now always lands.`)
    expect(ask).not.toContain('Give it again, shorter')
  })

  it('a rewrite to the overview lands under the limit, and every kept line is in the file or moved, word for word and in order', () => {
    const overview = linesOf(1_800, (i) => `- part ${i}: owned by the acme team, stands at review`).join('\n')
    const f = fitAgentMemory(shape, overview, 'replace', NOW)
    expect(sized(f.text)).toBeLessThanOrEqual(AGENT_MEMORY_MAX_CHARS)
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
    expect(agentMemoryPrompt({ text: same.text, at: NOW }, 'Garden lead')).toMatch(/so no entry can be added: your own text has \d+ characters, the lines Walnut keeps \(another's, the user's words\) take \d+; keep your own under \d+\. Answer with replace/)
    // Writing the same again moves nothing more and is not shorter: refused, the file kept.
    expect(() => fitAgentMemory(same.text, same.text, 'replace', NOW)).toThrow(AgentMemoryTooLongError)
    // A step shorter, still over: lands.
    const step = same.text.split('\n').slice(40).join('\n')
    expect(fitAgentMemory(same.text, step, 'replace', NOW).text.length).toBeLessThan(same.text.length)
  })

  it('the turn-end answer lands too, carrying the lines to move', () => {
    const out = applyAgentMemoryAnswer({ text: shape, at: NOW }, { mode: 'replace', content: '# Garden\n- two parts, both with the acme team' }, NOW, NOW)
    expect(out.outcome).toBe('written')
    expect(sized(out.memory!.text)).toBeLessThanOrEqual(AGENT_MEMORY_MAX_CHARS)
    expect([...keptLines(out.memory!.text), ...out.memory!.move_out!]).toEqual(kept)
  })

  it('over only by kept lines (its own text within its half), the ask no longer asks to shrink, and the next entry lands', () => {
    const own = linesOf(2_000, (i) => `- part ${i}: owned by the acme team`)
    const file = [...own, ...kept].join('\n')
    expect(file.length).toBeGreaterThan(AGENT_MEMORY_MAX_CHARS)
    expect(ownChars(file)).toBeLessThanOrEqual(HALF)
    const ask = agentMemoryPrompt({ text: file, at: NOW }, 'Garden lead')
    expect(ask).toContain(`only by the lines Walnut keeps: your own text has ${ownChars(file)} characters`)
    expect(ask).toContain('You are not asked to shorten it')
    expect(ask).not.toMatch(/answer with replace and the whole file rewritten/i)
    // The readback after a compaction picks the same words: never that every entry is refused.
    const back = agentMemoryAfterCompaction({ title: 'Garden lead' }, { text: file, at: NOW })
    expect(back).toContain('only by the lines Walnut keeps')
    expect(back).not.toContain('every entry added to it is refused')
    const f = fitAgentMemory(file, 'the lagoon review is done', 'append', NOW)
    expect(sized(f.text)).toBeLessThanOrEqual(AGENT_MEMORY_MAX_CHARS)
    expect(f.text).toContain('- 2026-12-11: the lagoon review is done')
    expect([...keptLines(f.text), ...f.moved]).toEqual(kept)
  })

  it('a line in a code fence or a table row is never a kept line: it counts as the writer\'s own and never moves', () => {
    const fenced = ['```', '- 2026-11-02 (by the Garden VP): a sample entry inside a fence', '```'].join('\n')
    const table = '| part | note |\n|---|---|\n| lagoon | the user said: "keep it" |'
    expect(ownChars(fenced)).toBe(fenced.length)
    expect(ownChars(table)).toBe(table.length)
    const file = [fenced, table, ...kept].join('\n')
    const f = fitAgentMemory(file, file, 'replace', NOW)
    expect(f.moved.length).toBeGreaterThan(0)
    expect(f.text.startsWith(`${fenced}\n${table}\n`)).toBe(true)
    expect(f.moved.some((l) => fenced.includes(l) || table.includes(l))).toBe(false)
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

  it('a write retried after a crash between the move and MEMORY.md\'s write adds the moved lines once', async () => {
    const { text: shape, kept } = realShape()
    const other = (await addTask({ title: 'Lagoon lead', project: 'Garden' })).task
    await changeNodeMemory(other.id, () => ({ text: shape, at: NOW }))
    const movedFile = path.join(notesDirOf(other.id), FROM_THE_USER_FILE)
    const put = () => request(app()).put(`/api/v1/tasks/${other.id}/agent-memory`).send({ mode: 'replace', content: '# Lagoon\n- two parts, both with the acme team' })
    crash.next = true
    expect((await put()).status).toBe(500)
    // The lines are in their file, and MEMORY.md is as it was.
    const afterCrash = await fs.readFile(movedFile, 'utf-8')
    expect((await readNodeMemory(other.id))!.text).toBe(shape)
    const retried = await put()
    expect(retried.status).toBe(200)
    expect(await fs.readFile(movedFile, 'utf-8')).toBe(afterCrash)
    const movedLines = kept.slice(kept.length - retried.body.moved)
    expect(afterCrash.split(movedLines[0]!)).toHaveLength(2)
    // The answer carries the file's own count of moved lines, as a read now does.
    expect(retried.body.memory.moved).toEqual((await readNodeMemory(other.id))!.moved)

    // An offline replay names its move by its op key: the same key twice is one block.
    const third = (await addTask({ title: 'Reef lead', project: 'Garden' })).task
    await changeNodeMemory(third.id, () => ({ text: shape, at: NOW }))
    const replay = () => changeNodeMemory(third.id, (cur) => {
      const f = fitAgentMemory(cur!.text, '# Reef\n- one part', 'replace', NOW)
      return { text: f.text, at: NOW, move_out: f.moved, move_id: 'devbox|op-1|1' }
    })
    crash.next = true
    await expect(replay()).rejects.toThrow('the box went down')
    await replay()
    const reef = await fs.readFile(path.join(notesDirOf(third.id), FROM_THE_USER_FILE), 'utf-8')
    expect(reef.match(/^## Moved .* \(move devbox_op-1_1\)$/gm)).toHaveLength(1)
  })

  it('a node never writes or removes the moved lines\' file', () => {
    expect(() => checkOwnNote(lead.id, FROM_THE_USER_FILE, '')).toThrow(MemoryFolderError)
    expect(() => checkOwnNote(lead.id, FROM_THE_USER_FILE, 'mine now')).toThrow(/Walnut's own file/)
  })
})
