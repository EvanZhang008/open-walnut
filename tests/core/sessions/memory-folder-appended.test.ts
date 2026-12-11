/**
 * Walnut's appended files in a node's memory folder (left-out.md, from-the-user.md) stay bounded (2026-12-11
 * review: left-out.md grew without bound and agent_memory_read returned it whole):
 * - a line already anywhere in left-out.md is not appended again (artifacts/node-memory.ts appendLines);
 * - a read answers the file's last 12,000 characters from a line start, or the range asked, with a line saying
 *   what is above and below (memory-folder.ts appendedPart), through the route and the op;
 * - past 256 KB the file is renamed to `<name>-<date>.md` and a new one starts; nothing is deleted, and the
 *   archive is Walnut's own file too.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-memory-folder-appended'))

import express from 'express'
import request from 'supertest'
import { WALNUT_HOME } from '../../../src/constants.js'
import { APPENDED_FILE_MAX_BYTES, changeNodeMemory } from '../../../src/core/artifacts/node-memory.js'
import { notesDirOf } from '../../../src/core/artifacts/paths.js'
import { LEFT_OUT_FILE } from '../../../src/core/sessions/agent-memory.js'
import {
  APPENDED_READ_CHARS, MemoryFolderError, appendedPart, checkOwnNote, isAppendedFile, listMemoryFiles, readMemoryFile,
} from '../../../src/core/sessions/memory-folder.js'
import { addTask } from '../../../src/core/task-manager.js'
import { agentMemoryV1Router } from '../../../src/web/routes/agent-memory-v1.js'
import { errorHandler } from '../../../src/web/middleware/error-handler.js'

const NOW = '2026-12-11T16:00:00.000Z'

const app = () => {
  const a = express()
  a.use(express.json({ limit: '1mb' }))
  a.use('/api/v1', agentMemoryV1Router)
  a.use(errorHandler)
  return a
}

/** A file of `n` numbered rule lines, each about 60 characters. */
const rules = (n: number, tag: string): string[] => Array.from({ length: n }, (_, i) => `- Rule ${tag} ${i}: always check the lagoon build first.`)

describe('appendedPart: the end of an appended file, or a range, never the whole', () => {
  const text = rules(600, 'a').join('\n')

  it('answers a small file whole, with no part', () => {
    expect(appendedPart('- one\n- two', LEFT_OUT_FILE)).toEqual({ text: '- one\n- two' })
  })

  it('answers the last 12,000 characters from a line start, and says what is above and how to read it', () => {
    const { text: shown, part } = appendedPart(text, LEFT_OUT_FILE)
    expect(part!.end).toBe(text.length)
    expect(text.length - part!.offset).toBeLessThanOrEqual(APPENDED_READ_CHARS)
    expect(text[part!.offset - 1]).toBe('\n')
    const [note, ...body] = shown.split('\n')
    expect(note).toContain(`${part!.offset.toLocaleString('en-US')} of this file's ${text.length.toLocaleString('en-US')} characters are above`)
    expect(note).toContain('agent_memory_read {"file":"left-out.md","offset":0}')
    expect(body.join('\n')).toBe(text.slice(part!.offset))
    expect(part!.lead).toBe(note!.length + 1)
  })

  it('answers a range from an offset, ending at a line end, with what is below', () => {
    const { text: shown, part } = appendedPart(text, LEFT_OUT_FILE, { offset: 0, limit: 1_000 })
    expect(part).toMatchObject({ offset: 0, lead: 0 })
    expect(part!.end).toBeLessThanOrEqual(1_000)
    expect(text[part!.end - 1]).toBe('\n')
    expect(shown.startsWith(text.slice(0, part!.end))).toBe(true)
    expect(shown).toContain(`more characters below: agent_memory_read {"file":"left-out.md","offset":${part!.end}}`)
    // No limit past the read's own room.
    expect(appendedPart(text, LEFT_OUT_FILE, { offset: 0, limit: 999_999 }).part!.end).toBeLessThanOrEqual(APPENDED_READ_CHARS)
  })

  it('names the archives Walnut\'s own, and an agent may not write them', () => {
    for (const n of ['left-out.md', 'from-the-user.md', 'left-out-2026-12-11.md', 'from-the-user-2026-12-11-2.md']) expect(isAppendedFile(n), n).toBe(true)
    for (const n of ['left-out-notes.md', 'my-left-out.md', 'release-steps.md']) expect(isAppendedFile(n), n).toBe(false)
    expect(() => checkOwnNote('t1', 'left-out-2026-12-11.md', 'x')).toThrow(MemoryFolderError)
  })
})

describe('the file on disk: no line twice, a read of its end, and a new file past 256 KB', () => {
  let id: string
  beforeAll(async () => {
    await fs.rm(WALNUT_HOME, { recursive: true, force: true })
    await fs.mkdir(WALNUT_HOME, { recursive: true })
    id = (await addTask({ title: 'Garden lead', project: 'Garden' })).task.id
  })
  afterAll(async () => {
    await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  })

  const leftOut = () => fs.readFile(path.join(notesDirOf(id), LEFT_OUT_FILE), 'utf-8')
  const count = (hay: string, needle: string) => hay.split('\n').filter((l) => l.trim() === needle).length

  it('a line already in left-out.md is not appended again; a new one is', async () => {
    await changeNodeMemory(id, () => ({ text: '- keep\n- the reef rule', at: NOW }))
    await changeNodeMemory(id, (cur) => ({ ...cur!, text: '- keep', at: NOW, left_out: ['- the reef rule'] }))
    // The same line comes back and is left out again, with a new one.
    await changeNodeMemory(id, (cur) => ({ ...cur!, text: '- keep\n- the reef rule\n- the orchard rule', at: '2026-12-11T16:01:00.000Z' }))
    await changeNodeMemory(id, (cur) => ({ ...cur!, text: '- keep', at: '2026-12-11T16:02:00.000Z', left_out: ['- the reef rule', '- the orchard rule'] }))
    const text = await leftOut()
    expect(count(text, '- the reef rule')).toBe(1)
    expect(count(text, '- the orchard rule')).toBe(1)
    // Everything left out again already there: no empty block either.
    await changeNodeMemory(id, (cur) => ({ ...cur!, text: '- keep\n- the reef rule', at: '2026-12-11T16:03:00.000Z' }))
    const blocks = (await leftOut()).match(/^## Left out /gm)!.length
    await changeNodeMemory(id, (cur) => ({ ...cur!, text: '- keep', at: '2026-12-11T16:04:00.000Z', left_out: ['- the reef rule'] }))
    expect((await leftOut()).match(/^## Left out /gm)!.length).toBe(blocks)
  })

  it('a read through the route answers its end, and a range with offset; the op pages the file by it', async () => {
    // Grow it past what one read answers.
    const lines = rules(400, 'r')
    await changeNodeMemory(id, (cur) => ({ ...cur!, text: ['- keep', ...lines].join('\n'), at: '2026-12-11T16:05:00.000Z' }))
    await changeNodeMemory(id, (cur) => ({ ...cur!, text: '- keep', at: '2026-12-11T16:06:00.000Z', left_out: lines }))
    const whole = await leftOut()
    expect(whole.length).toBeGreaterThan(APPENDED_READ_CHARS)
    const tail = await request(app()).get(`/api/v1/tasks/${id}/memory-files/${LEFT_OUT_FILE}`)
    expect(tail.status).toBe(200)
    expect(tail.body).toMatchObject({ name: LEFT_OUT_FILE, walnut: true, part: { end: whole.length, total: whole.length } })
    expect(tail.body.text.length).toBeLessThan(APPENDED_READ_CHARS + 400)
    expect(tail.body.text).toContain(lines.at(-1))
    const head = await request(app()).get(`/api/v1/tasks/${id}/memory-files/${LEFT_OUT_FILE}?offset=0&limit=2000`)
    expect(head.body.part).toMatchObject({ offset: 0 })
    expect(head.body.text.startsWith('# Lines left out of MEMORY.md')).toBe(true)
    // Read range by range from 0, every character of the file comes back once, in order.
    let at = 0
    let got = ''
    for (let i = 0; i < 20 && at < whole.length; i++) {
      const r = await readMemoryFile(id, LEFT_OUT_FILE, { range: { offset: at } })
      const p = r.part ?? { offset: at, end: whole.length, lead: 0, total: whole.length }
      got += whole.slice(p.offset, p.end)
      expect(r.text.slice(p.lead, p.lead + (p.end - p.offset))).toBe(whole.slice(p.offset, p.end))
      at = p.end
    }
    expect(got).toBe(whole)
  })

  it('past 256 KB the file is renamed to left-out-<date>.md and a new one starts; no line is lost', async () => {
    const before = await leftOut()
    const big = rules(Math.ceil(APPENDED_FILE_MAX_BYTES / 50), 'big')
    await changeNodeMemory(id, (cur) => ({ ...cur!, text: ['- keep', ...big].join('\n'), at: '2026-12-11T17:00:00.000Z' }))
    await changeNodeMemory(id, (cur) => ({ ...cur!, text: '- keep', at: '2026-12-11T17:01:00.000Z', left_out: big }))
    const archive = path.join(notesDirOf(id), 'left-out-2026-12-11.md')
    expect(await fs.readFile(archive, 'utf-8')).toBe(before)
    const now = await leftOut()
    expect(now.startsWith('# Lines left out of MEMORY.md')).toBe(true)
    for (const l of [big[0]!, big.at(-1)!]) expect(now).toContain(l)
    const files = await listMemoryFiles(id)
    expect(files.find((f) => f.name === 'left-out-2026-12-11.md')).toMatchObject({ walnut: true })
    // Its archive reads as its end too.
    expect((await readMemoryFile(id, 'left-out-2026-12-11.md')).walnut).toBe(true)
  })
})
