/**
 * Guard: a write of a task's own MEMORY.md never loses a line (2026-12-11: after the limit went to 6,000,
 * leads' rewrites left out about 165 and 120 of their own rule lines; Walnut put back only the kept ones
 * and listed the rest, capped, in the file's header, so they were gone from disk).
 *
 * The class, not the case: for random files and for real shaped ones (many short rule lines, kept lines,
 * code fences, tables, headings, a pointer already there, a file over the limit), every append and replace
 * (confirm_drop on and off) through the one rule (agent-memory.ts fitAgentMemory) and the one write
 * (artifacts/node-memory.ts changeNodeMemory) leaves every non-empty line it had in the new MEMORY.md, in
 * from-the-user.md (kept lines moved for room) or in left-out.md (what a rewrite left out), word for word.
 * Through the route and the turn-end answer; the offline replay is drain-agent-memory.test.ts's.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-agent-memory-no-drop'))

import express from 'express'
import request from 'supertest'
import { WALNUT_HOME } from '../../../src/constants.js'
import { changeNodeMemory, readNodeMemory } from '../../../src/core/artifacts/node-memory.js'
import { notesDirOf } from '../../../src/core/artifacts/paths.js'
import * as limits from '../../../src/core/sessions/agent-memory-limits.js'
import {
  AGENT_MEMORY_MAX_CHARS, AgentMemoryTooLongError, FROM_THE_USER_FILE, MOVED_POINTER, applyAgentMemoryAnswer, fitAgentMemory,
} from '../../../src/core/sessions/agent-memory.js'
import { addTask, updateTaskRaw } from '../../../src/core/task-manager.js'
import { agentMemoryV1Router } from '../../../src/web/routes/agent-memory-v1.js'
import { errorHandler } from '../../../src/web/middleware/error-handler.js'

const NOW = '2026-12-11T15:32:25.000Z'
/** The file a rewrite's left-out lines go to (named here too, so this guard reads the same file on any release). */
const LEFT_OUT = 'left-out.md'

/** A small seeded generator: the same cases every run, so a failure is reproducible by its seed. */
function rng(seed: number): () => number {
  let s = seed >>> 0
  return () => {
    s = (s + 0x6d2b79f5) >>> 0
    let t = s
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296
  }
}
const pick = <T,>(r: () => number, xs: readonly T[]): T => xs[Math.floor(r() * xs.length)]!

const TOPICS = ['lagoon build', 'garden review', 'acme deploy', 'reef audit', 'marina report', 'harvest plan', 'orchard sync']
const VERBS = ['Ask before', 'Never skip', 'Always check', 'Report once on', 'Wait for the owner on', 'Keep one thread for']

/** One line of a lead's file: its own rule lines, kept lines (another's or the user's words), headings, code, tables. */
function lineOf(r: () => number, i: number, keptHeavy: boolean): string[] {
  const t = pick(r, TOPICS)
  // A kept-heavy file (an older one's many entries of others and the user's words): half its lines are kept ones.
  const k = keptHeavy && r() < 0.5 ? 0.45 + r() * 0.17 : r()
  if (k < 0.45) return [`- ${pick(r, VERBS)} the ${t}, rule ${i}.`]
  if (k < 0.55) return [`- 2026-11-${String(1 + (i % 28)).padStart(2, '0')} (by the Garden VP): the ${t} part ${i} is owned by the acme team.`]
  if (k < 0.62) return [`- The user said: "keep the ${t} notes in the doc, number ${i}".`]
  if (k < 0.7) return [`## ${t} ${i}`]
  if (k < 0.76) return ['```', `walnut check --part ${i} --topic "${t}"`, '```']
  if (k < 0.82) return ['| part | owner |', '|---|---|', `| ${t} ${i} | acme |`]
  if (k < 0.86) return [`${t} ${i}: one more fact, 42 units.`]
  return [`- ${t} ${i} stands at review (owner: the acme team, gate ${i % 7}).`]
}

function fileOf(r: () => number, lines: number): string {
  const out: string[] = []
  const keptHeavy = r() < 0.3
  for (let i = 0; i < lines; i++) out.push(...lineOf(r, i, keptHeavy))
  if (r() < 0.15) out.splice(Math.floor(out.length / 2), 0, MOVED_POINTER)
  return out.join('\n')
}

/** A writer's rewrite of `before`: some of its lines kept, some reworded, some new; or a short overview. */
function rewriteOf(r: () => number, before: string): string {
  const k = r()
  if (k < 0.15) return '# Overview\n- two parts, both with the acme team, at review.'
  const out: string[] = []
  for (const l of before.split('\n')) {
    const x = r()
    if (x < 0.4) out.push(l)
    else if (x < 0.55) out.push(`${l.replace(/rule \d+/, 'rule kept')} (merged)`)
    else if (x < 0.6) out.push(`- a new fact about the ${pick(r, TOPICS)}.`)
  }
  return out.join('\n') || '- nothing left but this.'
}

const nonEmpty = (text: string): string[] => text.split('\n').map((l) => l.trim()).filter(Boolean)

/** Lines of `before` that are in none of the places a write may leave them. */
function lost(before: string, ...places: string[]): string[] {
  const there = new Set(places.flatMap(nonEmpty))
  return nonEmpty(before).filter((l) => !there.has(l))
}

/** The real shapes: the VP's file of many short rule lines with kept lines, and an older one over the limit. */
function realShapes(): Array<{ name: string; text: string }> {
  const rules = Array.from({ length: 190 }, (_, i) => `- ${VERBS[i % VERBS.length]} the ${TOPICS[i % TOPICS.length]}, rule ${i}.`)
  const kept = Array.from({ length: 40 }, (_, i) => (i % 2
    ? `- 2026-11-${String(1 + (i % 28)).padStart(2, '0')} (by the Garden VP): part ${i} of the lagoon work is owned by the acme team`
    : `- The user said: "ask before any change to the plan, number ${i}"`))
  const fence = ['```', 'walnut check --all', '```']
  const table = ['| part | owner |', '|---|---|', '| lagoon | acme |']
  return [
    { name: 'many short rule lines', text: ['# Rules', ...rules.slice(0, 120), ...fence, ...table].join('\n') },
    { name: 'rules and kept lines, over the limit', text: ['# Rules', ...rules, '## Kept', ...kept].join('\n') },
    { name: 'a pointer already there', text: [...rules.slice(0, 60), MOVED_POINTER, ...kept.slice(0, 10)].join('\n') },
  ]
}

describe('the rule (fitAgentMemory): every line of the file is kept, moved or left out, word for word', () => {
  it('names its file left-out.md', () => {
    expect((limits as Record<string, unknown>).LEFT_OUT_FILE).toBe(LEFT_OUT)
  })

  it('for 400 random files and rewrites, append and replace, confirm_drop on and off', () => {
    // How many cases landed with lines left out and with kept lines moved: the guard must reach both.
    const reached = { landed: 0, leftOut: 0, moved: 0 }
    for (let seed = 1; seed <= 400; seed++) {
      const r = rng(seed)
      const before = fileOf(r, 5 + Math.floor(r() * 220))
      const mode = r() < 0.25 ? 'append' as const : 'replace' as const
      const content = mode === 'append' ? `the ${pick(r, TOPICS)} moved on` : rewriteOf(r, before)
      const confirmDrop = r() < 0.4
      let f: ReturnType<typeof fitAgentMemory>
      try { f = fitAgentMemory(before, content, mode, NOW, { confirmDrop }) } catch (err) {
        // Refused whole: nothing changed, so nothing was lost.
        expect(err, `seed ${seed}`).toBeInstanceOf(AgentMemoryTooLongError)
        continue
      }
      const leftOut = (f as { leftOut?: string[] }).leftOut ?? []
      reached.landed++
      // The limit holds beside it: a write leaves the file over the limit only when it leaves it shorter.
      if (f.text.length > AGENT_MEMORY_MAX_CHARS) expect(f.text.length, `seed ${seed}: over the limit`).toBeLessThan(before.trim().length)
      if (leftOut.length) reached.leftOut++
      if (f.moved.length) reached.moved++
      expect(lost(before, f.text, f.moved.join('\n'), leftOut.join('\n')), `seed ${seed} (${mode}${confirmDrop ? ', confirm_drop' : ''})`).toEqual([])
      // In order: the left-out lines as the file had them.
      const order = nonEmpty(before)
      let at = -1
      for (const l of leftOut) { const i = order.indexOf(l.trim(), at + 1); expect(i, `seed ${seed}: "${l}" out of order`).toBeGreaterThan(at); at = i }
    }
    expect(reached.landed).toBeGreaterThan(200)
    expect(reached.leftOut).toBeGreaterThan(100)
    expect(reached.moved).toBeGreaterThan(5)
  })

  for (const shape of realShapes()) {
    it(`a real shape (${shape.name}): rewritten to an overview, with and without confirm_drop`, () => {
      for (const confirmDrop of [false, true]) {
        const f = fitAgentMemory(shape.text, '# Overview\n- two parts, both with the acme team.', 'replace', NOW, { confirmDrop })
        const leftOut = (f as { leftOut?: string[] }).leftOut ?? []
        expect(lost(shape.text, f.text, f.moved.join('\n'), leftOut.join('\n'))).toEqual([])
      }
    })
  }
})

const app = () => {
  const a = express()
  a.use(express.json({ limit: '1mb' }))
  a.use('/api/v1', agentMemoryV1Router)
  a.use(errorHandler)
  return a
}

describe('the write (changeNodeMemory): every line is on disk after it', () => {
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

  const disk = async (id: string): Promise<string[]> => {
    const read = (name: string) => fs.readFile(path.join(notesDirOf(id), name), 'utf-8').catch(() => '')
    return [(await readNodeMemory(id))?.text ?? '', await read(FROM_THE_USER_FILE), await read(LEFT_OUT)]
  }

  it('through the route and the turn-end answer, 40 random writes in a row on one file, and the real shapes', async () => {
    // Every line any version of the file ever held stays on disk, across a chain of writes.
    const seen: string[] = []
    let landed = 0
    let current = fileOf(rng(7), 120)
    await changeNodeMemory(lead.id, () => ({ text: current, at: NOW }))
    seen.push(current)
    for (let seed = 1; seed <= 40; seed++) {
      const r = rng(1_000 + seed)
      const mode = r() < 0.25 ? 'append' as const : 'replace' as const
      const content = mode === 'append' ? `the ${pick(r, TOPICS)} moved on, ${seed}` : r() < 0.2 ? `${current}\n${fileOf(r, 40)}` : rewriteOf(r, current)
      if (r() < 0.5) {
        const put = await request(app()).put(`/api/v1/tasks/${lead.id}/agent-memory`).send({ mode, content, ...(r() < 0.4 ? { confirm_drop: true } : {}) })
        expect([200, 413], `seed ${seed}`).toContain(put.status)
        if (put.status === 200) landed++
      } else {
        await changeNodeMemory(lead.id, (cur) => {
          const out = applyAgentMemoryAnswer(cur, { mode, content }, cur?.at, new Date(Date.parse(NOW) + seed * 1_000).toISOString())
          if (out.outcome === 'written') landed++
          return out.memory
        })
      }
      current = (await readNodeMemory(lead.id))?.text ?? ''
      seen.push(current)
      const places = await disk(lead.id)
      for (const v of seen) expect(lost(v, ...places), `seed ${seed} (${mode})`).toEqual([])
    }
    expect(landed).toBeGreaterThan(15)
    expect(await fs.readFile(path.join(notesDirOf(lead.id), LEFT_OUT), 'utf-8')).toMatch(/^## Left out \S+ \(move [^)\s]+\)$/m)
  })

  it('the real shapes, rewritten to an overview through the route, confirm_drop on and off', async () => {
    for (const [i, shape] of realShapes().entries()) {
      for (const confirmDrop of [false, true]) {
        const t = (await addTask({ title: `Reef lead ${i} ${confirmDrop}`, project: 'Garden' })).task
        await changeNodeMemory(t.id, () => ({ text: shape.text, at: NOW }))
        const put = await request(app()).put(`/api/v1/tasks/${t.id}/agent-memory`).send({ mode: 'replace', content: '# Overview\n- two parts, both with the acme team.', ...(confirmDrop ? { confirm_drop: true } : {}) })
        expect(put.status).toBe(200)
        expect(lost(shape.text, ...(await disk(t.id))), `${shape.name}${confirmDrop ? ', confirm_drop' : ''}`).toEqual([])
      }
    }
  })
})
