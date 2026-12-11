/**
 * Walnut's appended files in a node's memory folder (left-out.md, from-the-user.md) stay bounded and never hide a
 * line (2026-12-11 reviews):
 * - every left-out line is appended whole, in order, each write: a rule put back and left out again is at the
 *   file's end again, and a Markdown block keeps its fences and headings (artifacts/node-memory.ts appendLines);
 * - past 256 KB the file is renamed to `<name>.part-<date>.md` and a new one starts whose heading names it; an
 *   agent's own `left-out-<date>.md` note stays its own;
 * - the route answers the whole file (frozen /api/v1), so an older host's op reads all of it; the op shows an
 *   agent the file's end, paged in the file's own characters (src/ops/tasks.ts appendedTail), and a section
 *   read pages to its end.
 */
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest'
import fs from 'node:fs/promises'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-memory-folder-appended'))

import express from 'express'
import request from 'supertest'
import { WALNUT_HOME } from '../../../src/constants.js'
import { APPENDED_FILE_MAX_BYTES, changeNodeMemory, earlierPartLine, readNodeMemory } from '../../../src/core/artifacts/node-memory.js'
import { notesDirOf } from '../../../src/core/artifacts/paths.js'
import { LEFT_OUT_FILE } from '../../../src/core/sessions/agent-memory.js'
import { MemoryFolderError, checkOwnNote, isAppendedFile, listMemoryFiles, readMemoryFile } from '../../../src/core/sessions/memory-folder.js'
import { addTask } from '../../../src/core/task-manager.js'
import { agentMemoryV1Router } from '../../../src/web/routes/agent-memory-v1.js'
import { errorHandler } from '../../../src/web/middleware/error-handler.js'
import '../../../src/ops/index.js'
import { getOp } from '../../../src/ops/registry.js'
import { APPENDED_TAIL_CHARS } from '../../../src/ops/tasks.js'

const NOW = '2026-12-11T16:00:00.000Z'

const app = () => {
  const a = express()
  a.use(express.json({ limit: '1mb' }))
  a.use('/api/v1', agentMemoryV1Router)
  a.use(errorHandler)
  return a
}

/** The op's `call`, answered by the real route. */
const routeCall = async (method: string, p: string) => {
  expect(method).toBe('GET')
  const r = await request(app()).get(`/api/v1${p}`)
  expect(r.status).toBe(200)
  return r.body
}

type Page = { text: string; page?: { shown?: string; next?: string; part?: string } }
/** agent_memory_read for an agent whose answer is held to `max` (the executor's caller.answer). */
const readOp = async (args: Record<string, unknown>, max = 23_000): Promise<Page> =>
  await getOp('agent_memory_read')!.handler!(args, routeCall as never, { kind: 'agent', answer: { max, surface: 'mcp' } } as never) as Page

/** The arguments of a page's `next` call, or undefined at the end. */
const nextArgs = (p: Page): Record<string, unknown> | undefined => {
  const m = /^agent_memory_read (\{.*\})$/.exec(p.page?.next ?? '')
  return m ? JSON.parse(m[1]!) as Record<string, unknown> : undefined
}
/** A page's text without Walnut's lines around it (the tail's first line, the page mark). */
const bodyOf = (p: Page): string => p.text.replace(/^\(Walnut: this is the end of the file\.[^\n]*\n/, '').replace(/\n\n\[Walnut: this is part of a longer document[\s\S]*$/, '')

/** A file of `n` numbered rule lines, each about 60 characters. */
const rules = (n: number, tag: string): string[] => Array.from({ length: n }, (_, i) => `- Rule ${tag} ${i}: always check the lagoon build first.`)

describe('the names: only `.part-` archives are Walnut\'s', () => {
  it('names the archives Walnut\'s own, and an agent may not write them; an agent\'s dated note stays its own', () => {
    for (const n of ['left-out.md', 'from-the-user.md', 'left-out.part-2026-12-11.md', 'from-the-user.part-2026-12-11-2.md']) expect(isAppendedFile(n), n).toBe(true)
    for (const n of ['left-out-2026-12-11.md', 'from-the-user-2026-12-11-2.md', 'left-out-notes.md', 'my-left-out.md', 'release-steps.md']) expect(isAppendedFile(n), n).toBe(false)
    expect(() => checkOwnNote('t1', 'left-out.part-2026-12-11.md', 'x')).toThrow(MemoryFolderError)
    expect(() => checkOwnNote('t1', LEFT_OUT_FILE, 'x')).toThrow(/lines your rewrites of MEMORY.md left out/)
    expect(checkOwnNote('t1', 'left-out-2026-12-11.md', 'x')).toBe('left-out-2026-12-11.md')
  })
})

describe('the file on disk and its reads', () => {
  let id: string
  beforeAll(async () => {
    await fs.rm(WALNUT_HOME, { recursive: true, force: true })
    await fs.mkdir(WALNUT_HOME, { recursive: true })
    id = (await addTask({ title: 'Garden lead', project: 'Garden' })).task.id
  })
  afterAll(async () => {
    await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  })
  afterEach(() => { vi.restoreAllMocks() })

  const leftOut = () => fs.readFile(path.join(notesDirOf(id), LEFT_OUT_FILE), 'utf-8')
  const count = (hay: string, needle: string) => hay.split('\n').filter((l) => l.trim() === needle).length

  it('a line left out, put back and left out again is appended again, at the end; a Markdown block keeps every line', async () => {
    const block = ['## Steps', '```', '- one', '- one', '```', '| a | b |', '|---|---|']
    await changeNodeMemory(id, () => ({ text: ['- keep', '- the reef rule', ...block].join('\n'), at: NOW }))
    await changeNodeMemory(id, (cur) => ({ ...cur!, text: '- keep', at: NOW, left_out: ['- the reef rule', ...block] }))
    // Another rewrite leaves out another line, then the agent puts the rule and the block back.
    await changeNodeMemory(id, (cur) => ({ ...cur!, text: '- keep\n- the orchard rule', at: '2026-12-11T16:00:30.000Z' }))
    await changeNodeMemory(id, (cur) => ({ ...cur!, text: '- keep', at: '2026-12-11T16:00:40.000Z', left_out: ['- the orchard rule'] }))
    await changeNodeMemory(id, (cur) => ({ ...cur!, text: ['- keep', '- the reef rule', ...block].join('\n'), at: '2026-12-11T16:01:00.000Z' }))
    await changeNodeMemory(id, (cur) => ({ ...cur!, text: '- keep', at: '2026-12-11T16:02:00.000Z', left_out: ['- the reef rule', ...block] }))
    const text = await leftOut()
    expect(count(text, '- the reef rule')).toBe(2)
    // The newest block is the whole set, in order, at the end.
    expect(text.endsWith(`\n${['- the reef rule', ...block].join('\n')}\n`)).toBe(true)
    expect(count(text, '```')).toBe(4)
    // A retry of the same write (same move id) adds nothing.
    const blocks = text.match(/^## Left out /gm)!.length
    await changeNodeMemory(id, (cur) => ({ ...cur!, text: '- keep', at: '2026-12-11T16:02:00.000Z', left_out: ['- the reef rule'], move_id: 'retry-1' }))
    await changeNodeMemory(id, (cur) => ({ ...cur!, text: '- keep', at: '2026-12-11T16:02:00.000Z', left_out: ['- the reef rule'], move_id: 'retry-1' }))
    expect((await leftOut()).match(/^## Left out /gm)!.length).toBe(blocks + 1)
  })

  it('the route answers the whole file, nothing inserted, no part: an older host\'s op pages all of it', async () => {
    const lines = rules(800, 'r')
    await changeNodeMemory(id, (cur) => ({ ...cur!, text: ['- keep', ...lines].join('\n'), at: '2026-12-11T16:05:00.000Z' }))
    await changeNodeMemory(id, (cur) => ({ ...cur!, text: '- keep', at: '2026-12-11T16:06:00.000Z', left_out: lines }))
    const whole = await leftOut()
    expect(whole.length).toBeGreaterThan(APPENDED_TAIL_CHARS * 2)
    const r = await request(app()).get(`/api/v1/tasks/${id}/memory-files/${LEFT_OUT_FILE}`)
    expect(r.status).toBe(200)
    expect(r.body.text).toBe(whole)
    expect(r.body).toMatchObject({ name: LEFT_OUT_FILE, walnut: true })
    expect(r.body).not.toHaveProperty('part')
    expect(r.body).not.toHaveProperty('lead')
    // The op before the tail view: a read with no caller cap answers the route's text as it is, and offset reads
    // from 0 (what that op did for a long answer) reach every character once, in order.
    const plain = await getOp('agent_memory_read')!.handler!({ task: id, file: LEFT_OUT_FILE }, routeCall as never, undefined as never) as Page
    expect(plain.text).toBe(whole)
    let args: Record<string, unknown> | undefined = { task: id, file: LEFT_OUT_FILE, offset: 0 }
    let got = ''
    for (let i = 0; args && i < 30; i++) {
      const p = await readOp(args)
      got += bodyOf(p)
      args = nextArgs(p)
    }
    expect(args).toBeUndefined()
    expect(got).toBe(whole)
  })

  it('the op shows an agent the end from a line start, says what is above, and pages on in the file\'s own characters', async () => {
    const whole = await leftOut()
    const tail = await readOp({ task: id, file: LEFT_OUT_FILE })
    const [first] = tail.text.split('\n')
    const body = bodyOf(tail)
    const start = whole.length - body.length
    expect(whole.slice(start)).toBe(body)
    expect(whole[start - 1]).toBe('\n')
    // Here the block holding the 12,000th character from the end opens more than a page earlier: the line start.
    const cut = whole.length - APPENDED_TAIL_CHARS
    expect(cut - (whole.lastIndexOf('\n## Left out ', cut) + 1)).toBeGreaterThan(APPENDED_TAIL_CHARS)
    expect(Math.abs(cut - start)).toBeLessThan(80)
    expect(first).toBe(`(Walnut: this is the end of the file. The ${start.toLocaleString('en-US')} characters above it hold the older lines: `
      + `agent_memory_read {"task":"${id}","file":"left-out.md","offset":0} reads it from the start.)`)
    expect(tail.page?.shown).toBe(`Characters ${start} to ${whole.length} of ${whole.length}.`)
    expect(tail.page?.next).toBe('This is the end of it.')
    // A smaller answer: the end comes in pages whose next offsets are the file's, to its last character.
    let p = await readOp({ task: id, file: LEFT_OUT_FILE }, 5_000)
    let got = bodyOf(p)
    let args = nextArgs(p)
    expect(args?.offset).toBe(start + got.length)
    for (let i = 0; args && i < 10; i++) {
      p = await readOp(args, 5_000)
      got += bodyOf(p)
      args = nextArgs(p)
    }
    expect(got).toBe(whole.slice(start))
    // _full (no cap) and a small file read whole.
    expect((await getOp('agent_memory_read')!.handler!({ task: id, file: LEFT_OUT_FILE }, routeCall as never, { kind: 'agent' } as never) as Page).text).toBe(whole)
  })

  it('the op starts the end at the block that holds it when that block opens within a page, so its lines carry their time', async () => {
    const other = (await addTask({ title: 'Orchard lead', project: 'Garden' })).task.id
    // Small blocks: the 12,000th character from the end falls inside one that opens a few hundred characters earlier.
    for (let i = 0; i < 60; i++) {
      const lines = rules(8, `b${i}`)
      await changeNodeMemory(other, (cur) => ({ ...(cur ?? {}), text: ['- keep', ...lines].join('\n'), at: `2026-12-11T10:${String(i).padStart(2, '0')}:00.000Z` }))
      await changeNodeMemory(other, (cur) => ({ ...cur!, text: '- keep', at: `2026-12-11T10:${String(i).padStart(2, '0')}:30.000Z`, left_out: lines }))
    }
    const whole = await fs.readFile(path.join(notesDirOf(other), LEFT_OUT_FILE), 'utf-8')
    const body = bodyOf(await readOp({ task: other, file: LEFT_OUT_FILE }))
    const start = whole.length - body.length
    const cut = whole.length - APPENDED_TAIL_CHARS
    expect(whole.slice(start)).toMatch(/^## Left out \S+ \(move [^)]+\)\n/)
    expect(start).toBe(whole.lastIndexOf('\n## Left out ', cut) + 1)
  })

  it('a section read pages to the section\'s end and never loops', async () => {
    const whole = await leftOut()
    const heading = /^## (Left out 2026-12-11T16:06:00\.000Z \(move [^)]+\))$/m.exec(whole)![1]!
    const from = whole.indexOf(`## ${heading}`)
    const to = whole.indexOf('\n## ', from + 1) < 0 ? whole.length : whole.indexOf('\n## ', from + 1) + 1
    let args: Record<string, unknown> | undefined = { task: id, file: LEFT_OUT_FILE, section: heading, limit: 2_000 }
    let got = ''
    const offsets: number[] = []
    for (let i = 0; args && i < 40; i++) {
      const p = await readOp(args)
      got += bodyOf(p)
      args = nextArgs(p)
      if (args) offsets.push(args.offset as number)
    }
    expect(args).toBeUndefined()
    expect(offsets.length).toBeGreaterThan(3)
    for (let i = 1; i < offsets.length; i++) expect(offsets[i]!).toBeGreaterThan(offsets[i - 1]!)
    expect(got).toBe(whole.slice(from, to))
  })

  it('past 256 KB the file is renamed to left-out.part-<date>.md and the new one\'s heading names it; no line is lost', async () => {
    const before = await leftOut()
    const big = rules(Math.ceil(APPENDED_FILE_MAX_BYTES / 50), 'big')
    await changeNodeMemory(id, (cur) => ({ ...cur!, text: ['- keep', ...big].join('\n'), at: '2026-12-11T17:00:00.000Z' }))
    await changeNodeMemory(id, (cur) => ({ ...cur!, text: '- keep', at: '2026-12-11T17:01:00.000Z', left_out: big }))
    const first = 'left-out.part-2026-12-11.md'
    expect(await fs.readFile(path.join(notesDirOf(id), first), 'utf-8')).toBe(before)
    const now = await leftOut()
    expect(now.startsWith('# Lines left out of MEMORY.md')).toBe(true)
    expect(now).toContain(`\n${earlierPartLine(first)}\n`)
    expect(earlierPartLine(first)).toContain(`agent_memory_read {"file":"${first}"}`)
    for (const l of [big[0]!, big.at(-1)!]) expect(now).toContain(l)
    const files = await listMemoryFiles(id)
    expect(files.find((f) => f.name === first)).toMatchObject({ walnut: true })
    expect((await readMemoryFile(id, first)).text).toBe(before)
    // Full again the same day: `-2`, and the new file names that one.
    const more = rules(Math.ceil(APPENDED_FILE_MAX_BYTES / 50), 'more')
    await changeNodeMemory(id, (cur) => ({ ...cur!, text: ['- keep', ...more].join('\n'), at: '2026-12-11T18:00:00.000Z' }))
    await changeNodeMemory(id, (cur) => ({ ...cur!, text: '- keep', at: '2026-12-11T18:01:00.000Z', left_out: more }))
    expect(await fs.readFile(path.join(notesDirOf(id), 'left-out.part-2026-12-11-2.md'), 'utf-8')).toBe(now)
    expect(await leftOut()).toContain(`\n${earlierPartLine('left-out.part-2026-12-11-2.md')}\n`)
  })

  it('a name it cannot look up (any error but not found) is never taken as free: the write fails, nothing is renamed', async () => {
    const was = await leftOut()
    const big = rules(Math.ceil(APPENDED_FILE_MAX_BYTES / 50), 'denied')
    await changeNodeMemory(id, (cur) => ({ ...cur!, text: ['- keep', ...big].join('\n'), at: '2026-12-12T09:00:00.000Z' }))
    const denied = Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' })
    // Only the look at an archive name fails; every other access works as it does.
    const access = fsp.access.bind(fsp)
    vi.spyOn(fsp, 'access').mockImplementation(async (p, mode) => {
      if (String(p).includes('.part-2026-12-12')) throw denied
      return access(p, mode)
    })
    await expect(changeNodeMemory(id, (cur) => ({ ...cur!, text: '- keep', at: '2026-12-12T09:01:00.000Z', left_out: big }))).rejects.toThrow(/EACCES/)
    vi.restoreAllMocks()
    expect(await leftOut()).toBe(was)
    expect((await fs.readdir(notesDirOf(id))).filter((n) => n.includes('2026-12-12'))).toEqual([])
    // MEMORY.md was not written without the lines either.
    expect((await readNodeMemory(id))!.text).toContain(big.at(-1)!)
  })

  it('a replayed write with an older time names its part after the newest one, and the new file names the part just renamed', async () => {
    // A part from a later day is already there (a write on 12-15); a host away since 12-13 replays its rewrite now.
    const later = path.join(notesDirOf(id), 'left-out.part-2026-12-15.md')
    await fs.writeFile(later, '# Lines left out of MEMORY.md\n\n## Left out 2026-12-15T08:00:00.000Z (move later)\n- a later line\n')
    const was = await leftOut()
    const big = (await readNodeMemory(id))!.text.split('\n').filter((l) => l.startsWith('- Rule denied'))
    expect(big.length).toBeGreaterThan(100)
    await changeNodeMemory(id, (cur) => ({ ...cur!, text: '- keep', at: '2026-12-13T09:01:00.000Z', left_out: big }))
    const renamed = 'left-out.part-2026-12-15-2.md'
    expect(await fs.readFile(path.join(notesDirOf(id), renamed), 'utf-8')).toBe(was)
    expect(await fs.readdir(notesDirOf(id))).not.toContain('left-out.part-2026-12-13.md')
    const now = await leftOut()
    expect(now).toContain(`\n${earlierPartLine(renamed)}\n`)
    for (const l of [big[0]!, big.at(-1)!]) expect(now).toContain(l)
  })
})
