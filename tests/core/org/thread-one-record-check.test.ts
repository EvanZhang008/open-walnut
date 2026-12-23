/**
 * The check of what older threads are read as (src/core/org/thread-one-record-check.ts, one-record-look.ts
 * `bad`) must see every way we know of getting it wrong. Each break below is done to the outcome, on
 * made-up threads of every shape; every thread it changed must be told, and with nothing broken none is.
 */
import { describe, expect, it } from 'vitest'
import { bad, lookAtNode, lookTotals, standsInside, type LookRow } from '../../../src/core/org/one-record-look.js'
import { oneRecordSteps } from '../../../src/core/org/thread-one-record.js'
import type { OrgThread, ThreadsFile } from '../../../src/core/org/threads-model.js'
import { MADE_UP_WORDS } from '../../helpers/made-up-threads.js'
import { AT, BREAKS, files, look, MARKS, NODE_BREAKS, SHAPES } from '../../helpers/one-record-breaks.js'

const NEVER = 'th-0000000000ff'

describe('what the check sees', () => {
  it('nothing broken: nothing told, and what became of each text is counted, with no word of one', () => {
    const { rows } = look()
    expect(rows.filter(bad).slice(0, 5)).toEqual([])
    expect(rows.length).toBeGreaterThan(1400)
    const totals = lookTotals(rows)
    expect(totals).toMatchObject({ bad: 0, faults: {}, lost: 0, gone: 0, back: 0 })
    const left = totals.left as Record<string, number>
    for (const k of ['summary: the same words are another message, open', 'first post: moved to the Description, open']) expect(left[k], `${k} in ${JSON.stringify(left)}`).toBeGreaterThan(0)
    const told = JSON.stringify(rows).toLowerCase()
    for (const w of MADE_UP_WORDS) expect(told).not.toContain(w)
  })
  it.each(Object.entries(BREAKS))('%s', (_name, brk) => {
    const { rows, broken } = look(brk)
    expect(broken.size).toBeGreaterThan(0)
    const told = new Set(rows.filter(bad).map((r) => `${r.node} ${r.thread}`))
    const missed = [...broken].filter((id) => !told.has(id))
    expect({ broken: broken.size, missed: missed.length, first: missed.slice(0, 3) }).toEqual({ broken: broken.size, missed: 0, first: [] })
  })
  it.each(Object.entries(NODE_BREAKS))('%s', (_name, brk) => {
    let broken = 0, told = 0
    for (const f of files) {
      const rows = [...lookAtNode({ ...f }, MARKS, AT, function* (file, marks) { const xs = [...oneRecordSteps(file, marks)].filter((x) => !!x); const left = brk(file.threads); for (const t of left) yield xs.find((x) => x.was.id === t.id)!; if (left.length !== file.threads.length) broken++ })]
      if (rows.some((r) => r?.faults?.['threads gone, new or in another order'])) told++
    }
    expect(broken).toBeGreaterThan(0)
    expect(told).toBe(broken)
  })
  it('a thread that cannot be read so is told, and the node\'s others are read', () => {
    const odd = { ...SHAPES[0]!, id: NEVER, opener: { from: 'node', at: AT, text: 5 } } as unknown as OrgThread
    const rows = [...lookAtNode({ version: 1, taskId: 'node-x', threads: [odd, SHAPES[1]!] } as ThreadsFile, MARKS, AT)].filter((r): r is LookRow => !!r)
    expect(rows.map((r) => [r.thread, bad(r)])).toEqual([[NEVER, true], [SHAPES[1]!.id, false]])
  })
  it('a thread that worked and has words he has not read comes to Needs you, counted by node', () => {
    const at = (min: number) => new Date(Date.parse(AT) - min * 60_000).toISOString()
    const said = (name: string, min: number, text: string, more: object = {}) => ({ name, at: at(min), filedAt: at(min), kind: 'update', from: 'summary', text, sid: 's1', ...more })
    // An older update the card no longer draws, and one that stands whole in the next, under one message of his.
    const t = { id: NEVER, title: 'The pump', state: 'working', by: 'agent', createdAt: at(90), updatedAt: at(20), reply: 'The hose is dry. Both are done.', replyAt: at(20),
      messages: [{ id: 'tm-0000000000ff', at: at(80), text: 'How is the pump?', req: 1, round: 'A', replies: [said('A1', 40, 'Both are done.', { placed: true }), said('A2', 20, 'The hose is dry. Both are done.', { placed: true })] }] } as unknown as OrgThread
    const rows = [...lookAtNode({ version: 1, taskId: 'node-y', threads: [t] } as ThreadsFile, MARKS, AT)].filter((r): r is LookRow => !!r)
    expect(rows[0]).toMatchObject({ messages: [3, 3], inside: 1 })
    expect(rows.filter(bad)).toEqual([])
    expect(rows[0]!.moved).toEqual(['working', 'read'])
    expect(lookTotals([{ ...rows[0]!, moved: ['working', 'read'] }, { ...rows[0]!, moved: ['waiting', 'needs'] }, { ...rows[0]!, moved: ['known', 'read'] }])).toMatchObject({ toNeedsYou: { count: 2, nodes: { 'node-y': 2 } }, inside: 3 })
  })
  it('a text stands inside another only as whole sentences', () => {
    expect(standsInside('Both are done.', 'The hose is dry. Both are done.')).toBe(true)
    expect(standsInside('P', 'Both are done.\n\nP\n\nG')).toBe(true)
    expect(standsInside('No', 'Nothing changed. No frost either.')).toBe(false)
    expect(standsInside('done.', 'Both are done.')).toBe(false)
    expect(standsInside('Both are done.', 'Both are done.')).toBe(false)
  })
})
