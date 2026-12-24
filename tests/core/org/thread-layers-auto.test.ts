/**
 * Walnut puts threads of one matter under one parent by itself (experiment threads_layers_auto;
 * src/core/org/thread-layers-auto-rules.ts and thread-layers-auto.ts). The rules' parts that are
 * code, the planner that turns the model's answer into writes, and the two reads on a real store,
 * the model stubbed at the thread check's one read seam. Invented garden and kitchen threads.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-layers-auto'))

import { WALNUT_HOME } from '../../../src/constants.js'
import '../../../src/core/config-manager.js'
import { setExperimentConfigReader } from '../../../src/core/experimental-cache.js'
import { setAuditReadOverride } from '../../../src/core/org/thread-audit-call.js'
import {
  agreedGroups, agreedUnder, apartOf, applyAutoPlans, fileCandidates, fileInput, groupInput, groupSet, mayAutoPlace, planFile, planGroups, readFileAnswer, readGroupAnswer, type AnsweredGroup,
} from '../../../src/core/org/thread-layers-auto-rules.js'
import { fileUnderOpen, groupNode, resetLayersAutoForTests } from '../../../src/core/org/thread-layers-auto.js'
import { normalizeBranchOf, WALNUT_PLACES, withBranch, type ThreadBranchOf } from '../../../src/core/org/thread-layers.js'
import { branchViaOf } from '../../../src/core/org/thread-layers-view.js'
import { normalizeThreads, type OrgThread, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import { readThreads, writeThreadsFor } from '../../../src/core/org/threads-store.js'
import { threadReceipt } from '../../../src/ops/org-answer-shapes.js'

const AT = '2026-12-02T10:00:00.000Z'
const NODE = 'garden-lead'
let n = 0
const hex = () => (++n).toString(16).padStart(12, '0')
const at = (min: number) => new Date(Date.parse(AT) + min * 60_000).toISOString()
/**
 * A thread the node opened with words of its own: Walnut places only such threads (threads_agent_files,
 * always on since 2026-12-19: a thread holding a message of his is the agent's to place, `hisThread`).
 */
const thread = (title: string, extra: Partial<OrgThread> = {}, min = n): OrgThread => {
  const id = `th-${hex()}`
  return { id, title, state: 'answered', createdAt: at(min), updatedAt: at(min), by: `task:${NODE}`, messages: [], opener: { text: `${title}?`, at: at(min), from: 'node', by: `task:${NODE}` }, reply: `${title}: done.`, ...extra }
}
/** The same thread holding his message. */
const hisThread = (title: string, extra: Partial<OrgThread> = {}, min = n): OrgThread =>
  thread(title, { by: 'human', opener: undefined, messages: [{ id: `tm-${hex()}`, at: at(min), text: `${title}?`, via: 'chat' }], ...extra }, min)
const under = (id: string, via: ThreadBranchOf['via'], by = via === 'walnut' ? 'agent' : 'human'): ThreadBranchOf => ({ id, by, at: AT, via })
const file = (threads: OrgThread[]): ThreadsFile => ({ version: 1, taskId: NODE, threads })
/** A parent name in the threads' own language (CJK test data, escaped). */
const GARDEN_FIX = '\u82b1\u56ed\u7ef4\u4fee'
const parentOf = (f: ThreadsFile, id: string) => f.threads.find((t) => t.id === id)?.branchOf

describe('who Walnut may place', () => {
  it('open, under nothing, not a parent itself, not refused by him', () => {
    const beds = thread('Plan the raised beds')
    const soil = thread('Soil for the beds', { branchOf: under(beds.id, 'said') })
    const f = file([beds, soil, thread('Edging', { branchOf: under(beds.id, 'moved') }), thread('Split off', { branchOf: under(beds.id, 'split') }), thread('Mine', { branchOf: under(beds.id, 'walnut') }), thread('Closed', { closed: { how: 'acked', at: AT, by: 'human' } }), thread('Said no', { branchRefused: { at: AT, apart: [beds.id] } }), hisThread('His own'), thread('Free')])
    const may = f.threads.filter((t) => mayAutoPlace(f, t)).map((t) => t.title)
    // beds is a parent (soil hangs under it): its rows would move with it. His own holds his message: the agent's to place.
    expect(may).toEqual(['Free'])
  })

  it('one level: a thread that came out of a branch goes under that branch\'s root', () => {
    const beds = thread('Plan the raised beds')
    const soil = thread('Soil for the beds', { branchOf: under(beds.id, 'said') })
    const mulch = thread('Mulch for the beds')
    const f = file([beds, soil, mulch])
    expect(planFile(f, mulch.id, soil.id)).toMatchObject({ under: beds.id, threads: [mulch.id] })
    const applied = applyAutoPlans(f, [planFile(f, mulch.id, soil.id)!], AT).file
    expect(parentOf(applied, mulch.id)).toMatchObject({ id: beds.id, by: 'agent', via: 'walnut', name: beds.title })
  })

  it('a closed thread never joins and never becomes a parent', () => {
    const beds = thread('Plan the raised beds', { closed: { how: 'acked', at: AT, by: 'human' } })
    const soil = thread('Soil for the beds')
    const gone = thread('Old question', { closed: { how: 'acked', at: AT, by: 'human' } })
    const f = file([beds, soil, gone])
    expect(planFile(f, soil.id, beds.id)).toBeNull()
    expect(planFile(f, gone.id, soil.id)).toBeNull()
    expect(planGroups(f, [{ threads: [1, 2], root: 1, name: null, why: '' }], [beds.id, soil.id])).toEqual([])
  })

  it('his take-out is final: recorded on the thread with what it hung beside; the Undo takes it off', () => {
    const beds = thread('Plan the raised beds')
    const soil = thread('Soil for the beds', { branchOf: under(beds.id, 'walnut') })
    const edging = thread('Edging for the beds', { branchOf: under(beds.id, 'walnut') })
    const out = withBranch(file([beds, soil, edging]), soil.id, null, { by: 'human', at: AT })
    const t = out.threads.find((x) => x.id === soil.id)!
    expect(t.branchOf).toBeUndefined()
    expect(t.branchRefused).toEqual({ at: AT, apart: [beds.id, edging.id] })
    // Never placed again, never grouped with what it was taken from, from either side.
    expect(mayAutoPlace(out, t)).toBe(false)
    expect(apartOf(out, edging.id, soil.id)).toBe(true)
    expect(planGroups(out, [{ threads: [1, 2], root: 1, name: null, why: '' }], [soil.id, edging.id])).toEqual([])
    // A session's take-out of a thread Walnut placed (a task, or one untracked: the same `by` as Walnut's) records the same no, and so does its move elsewhere.
    for (const by of ['agent', 'task:garden-lead'] as const) expect(withBranch(file([beds, soil, edging]), soil.id, null, { by, at: AT }).threads.find((x) => x.id === soil.id)!.branchRefused?.apart).toContain(beds.id)
    const pots = thread('Plant the pots')
    expect(withBranch(file([beds, soil, edging, pots]), soil.id, under(pots.id, 'said', 'task:garden-lead'), { by: 'task:garden-lead', at: AT }).threads.find((x) => x.id === soil.id)!.branchRefused?.apart).toContain(beds.id)
    // A session's take-out of a parent it named itself is no such no: nothing of Walnut's was undone.
    const named = thread('Named by the session', { branchOf: under(beds.id, 'said', 'task:garden-lead') })
    expect(withBranch(file([beds, named]), named.id, null, { by: 'task:garden-lead', at: AT }).threads.find((x) => x.id === named.id)!.branchRefused).toBeUndefined()
    // His Undo puts Walnut's placement back (it holds Walnut's key): the no is gone.
    const back = withBranch(out, soil.id, under(beds.id, 'walnut'), { by: 'human', at: AT, walnut: WALNUT_PLACES }).threads.find((x) => x.id === soil.id)!
    expect(back.branchOf?.via).toBe('walnut')
    expect(back.branchRefused).toBeUndefined()
  })

  it('a moved or said parent is never moved by Walnut', () => {
    const beds = thread('Plan the raised beds')
    const pots = thread('Plant the pots')
    const soil = thread('Soil for the beds', { branchOf: under(pots.id, 'moved') })
    const f = file([beds, pots, soil])
    expect(planFile(f, soil.id, beds.id)).toBeNull()
    // His move says soil is pots' matter: a thread read as soil's matter goes under pots, soil stays.
    expect(planGroups(f, [{ threads: [1, 3], root: 1, name: null, why: '' }], [beds.id, pots.id, soil.id])).toEqual([{ under: pots.id, threads: [beds.id], why: '' }])
  })
})

describe('the planner turns the model\'s answer into writes', () => {
  it('a malformed answer is no answer; junk groups are dropped', () => {
    expect(readGroupAnswer(null, 3)).toBeNull()
    expect(readGroupAnswer('I think 1 and 2 go together', 3)).toBeNull()
    expect(readGroupAnswer('{"groups":"1,2"}', 3)).toBeNull()
    expect(readGroupAnswer('```json\n{"groups":[{"threads":"1,2"},{"threads":[1,"T2",9,2],"root":7,"name":"  Beds  "}]}\n```', 3)).toEqual([{ threads: [1, 2], root: null, name: 'Beds', why: '' }])
    expect(readFileAnswer('{"under":null,"why":"its own matter"}', 3)).toEqual({ under: null, why: 'its own matter' })
    expect(readFileAnswer('{"under":12}', 3)).toBeUndefined()
    expect(readFileAnswer('no idea', 3)).toBeUndefined()
  })

  it('two reads are kept only where they agree: the same others under the same root, or both under a name', () => {
    const g = (threads: number[], root: number | null, name: string | null = null): AnsweredGroup => ({ threads, root, name, why: '' })
    expect(agreedGroups([g([1, 2, 3], 1)], [g([1, 3, 4], 1)])).toEqual([g([1, 3], 1)])
    // Another root, or a root against a name: unsure, apart.
    expect(agreedGroups([g([1, 2, 3], 1)], [g([1, 2, 3], 2)])).toEqual([])
    expect(agreedGroups([g([1, 2], null, 'Beds')], [g([1, 2], 1)])).toEqual([])
    expect(agreedGroups([g([1, 2], null, 'Beds')], [g([1, 2, 5], null, 'The beds')])).toEqual([g([1, 2], null, 'Beds')])
    expect(agreedGroups([g([1, 2], 1)], [])).toEqual([])
    // File reads: the same thread, or two of one matter (one root).
    const root = (k: number) => (k === 3 ? 'th-a' : k === 4 ? 'th-a' : `th-${k}`)
    expect(agreedUnder(3, 3, root)).toBe(3)
    expect(agreedUnder(3, 4, root)).toBe(3)
    expect(agreedUnder(3, 5, root)).toBeNull()
    expect(agreedUnder(3, null, root)).toBeNull()
  })

  it('an id not of this node, a group of one, and a thread in two groups place nothing', () => {
    const [a, b, c, d] = [thread('Kitchen tiles'), thread('Grout colour for the tiles'), thread('Oven repair'), thread('Oven door seal')]
    const f = file([a, b, c, d])
    const ids = [a.id, b.id, c.id, d.id]
    // Number 9 is no thread of the list: the group is left with one.
    const g = (threads: number[], root: number | null = threads[0]!, name: string | null = null): AnsweredGroup => ({ threads, root, name, why: '' })
    expect(planGroups(f, [g([1, 9])], ids)).toEqual([])
    expect(planGroups(f, [g([3])], ids)).toEqual([])
    // 2 in both groups: in neither, so the first is one thread and only the second stands.
    expect(planGroups(f, [g([1, 2]), g([2, 3, 4], 3)], ids)).toEqual([{ under: c.id, threads: [d.id], why: '' }])
    // A thread of another node is not in this file: a plan naming it writes nothing for it.
    expect(applyAutoPlans(f, [{ under: a.id, threads: ['th-0000ffff0000', b.id], why: '' }], AT).placed).toEqual([{ parent: a.id, threads: [b.id] }])
  })

  it('a group with no root goes under a named parent in the threads\' words; one touching a parent goes under it', () => {
    const [a, b, c] = [thread('Paint the fence'), thread('Fix the gate latch'), thread('Oil the hinges')]
    const f = file([a, b, c])
    const plans = planGroups(f, [{ threads: [1, 2, 3], root: null, name: GARDEN_FIX, why: 'one repair job' }], [a.id, b.id, c.id])
    expect(plans).toEqual([{ name: GARDEN_FIX, threads: [a.id, b.id, c.id], why: 'one repair job' }])
    const out = applyAutoPlans(f, plans, AT)
    const parent = out.placed[0]!.parent
    expect(parent).toMatch(/^th-/)
    for (const t of out.file.threads.filter((x) => x.id !== parent)) expect(t.branchOf).toMatchObject({ id: parent, name: GARDEN_FIX, by: 'agent', via: 'walnut' })
    // A new thread of that matter: under the named parent, not under its sibling.
    const d = thread('Gate hinge squeaks again')
    expect(planGroups({ threads: [...out.file.threads, d] }, [{ threads: [1, 2], root: 2, name: null, why: '' }], [a.id, d.id])).toEqual([{ under: parent, threads: [d.id], why: '' }])
  })

  it('the reads hold only open threads of the node, oldest first, the new one apart', () => {
    const [a, b] = [thread('Paint the fence', {}, 1), thread('Old', { closed: { how: 'acked', at: AT, by: 'human' } }, 2)]
    const later = thread('Later one', {}, 9)
    const made = thread('Which paint for the fence', {}, 5)
    const f = file([later, made, b, a])
    expect(fileCandidates(f, made).map((t) => t.id)).toEqual([a.id])
    const input = fileInput(made, fileCandidates(f, made), '<<m>>')
    expect(input).toContain('T1 (opened')
    expect(input).toContain('NEW (opened')
    expect(groupInput(groupSet(f).threads, '<<m>>')).not.toContain('Old')
  })
})

describe('older data and older versions', () => {
  it('a placement an older version wrote back without its via reads as Walnut\'s again', () => {
    expect(branchViaOf(undefined, 'agent')).toBe('walnut')
    expect(branchViaOf(undefined, 'human')).toBeUndefined()
    expect(normalizeBranchOf({ id: 'th-00000000aaaa', name: 'Beds', by: 'agent', at: AT }, 'th-00000000bbbb')?.via).toBe('walnut')
    // The new fields round-trip; a malformed one is dropped, never fatal.
    const raw = { threads: [{ ...thread('Beds'), branchRefused: { at: AT, apart: ['th-00000000aaaa', 'junk'] }, layersRead: AT }, { ...thread('Soil'), branchRefused: 'yes', layersRead: 7 }] }
    const [x, y] = normalizeThreads(raw, NODE).threads
    expect(x!.branchRefused).toEqual({ at: AT, apart: ['th-00000000aaaa'] })
    expect(x!.layersRead).toBe(AT)
    expect(y!.branchRefused).toBeUndefined()
    expect(y!.layersRead).toBeUndefined()
  })

  it('a session reads a thread\'s parent in the receipt it already reads', () => {
    const beds = thread('Plan the raised beds')
    expect(threadReceipt(thread('Soil', { branchOf: { ...under(beds.id, 'walnut'), name: beds.title } }))).toMatchObject({ branch_of: beds.id, branch_name: beds.title, branch_via: 'walnut' })
    expect(threadReceipt(thread('Alone'))).not.toHaveProperty('branch_of')
  })
})

describe('the two reads on a real store', () => {
  let switches: Record<string, boolean> = { threads_layers: true, threads_layers_auto: true, threads_agent_files: false }
  let calls: string[] = []
  const stub = (read: 'file' | 'group', answer: (input: string) => Promise<string> | string) => setAuditReadOverride(read, async (input) => { calls.push(input); return answer(input) })
  const stored = () => fs.readFile(path.join(WALNUT_HOME, 'org', 'threads', `${NODE}.json`), 'utf8')
  const seed = async (threads: OrgThread[]) => writeThreadsFor(NODE, () => ({ file: file(threads), out: null }))
  /** The number the input gives the thread with this title. */
  const noOf = (input: string, title: string) => new RegExp(`T(\\d+) \\(opened[^\\n]*\\n  Title: ${title}`).exec(input)?.[1]

  beforeEach(async () => {
    switches = { threads_layers: true, threads_layers_auto: true, threads_agent_files: false }
    setExperimentConfigReader(async () => ({ experimental: switches }))
    calls = []
    await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  })
  afterEach(() => { setAuditReadOverride('file', null); setAuditReadOverride('group', null); resetLayersAutoForTests() })
  afterAll(async () => { await fs.rm(WALNUT_HOME, { recursive: true, force: true }) })

  it('read 1 puts a new thread under the open thread it came out of', async () => {
    const beds = thread('Plan the raised beds', {}, 1)
    const tomato = thread('Tomato varieties', {}, 2)
    const soil = thread('Soil for the raised beds', {}, 3)
    await seed([beds, tomato, soil])
    stub('file', (input) => `{"under":${noOf(input, 'Plan the raised beds')},"why":"a question of the beds work"}`)
    expect(await fileUnderOpen(NODE, soil.id)).toBe('placed')
    expect((await readThreads(NODE)).threads.find((t) => t.id === soil.id)?.branchOf).toMatchObject({ id: beds.id, by: 'agent', via: 'walnut' })
  })

  it('unanimous: two agreeing answers ask a third, and a third that disagrees places nothing', async () => {
    const beds = thread('Plan the raised beds', {}, 1)
    const tomato = thread('Tomato varieties', {}, 2)
    const soil = thread('Soil for the raised beds', {}, 3)
    await seed([beds, tomato, soil])
    const before = await stored()
    let k = 0
    stub('file', (input) => (++k === 3 ? '{"under":null,"why":"its own matter"}' : `{"under":${noOf(input, 'Plan the raised beds')}}`))
    expect(await fileUnderOpen(NODE, soil.id)).toBe('apart')
    expect(calls.length).toBe(3)
    // Placed nowhere: only the mark that this read judged it (the group read does not read it again).
    const marked = await readThreads(NODE)
    expect(marked.threads.map((t) => t.branchOf)).toEqual([undefined, undefined, undefined])
    expect(marked.threads.filter((t) => t.layersRead).map((t) => t.id)).toEqual([soil.id])
    await seed([beds, tomato, soil])
    // Two answers that disagree: no third call, nothing placed.
    calls = []
    let j = 0
    stub('file', (input) => `{"under":${noOf(input, ++j === 1 ? 'Plan the raised beds' : 'Tomato varieties')}}`)
    expect(await fileUnderOpen(NODE, soil.id)).toBe('apart')
    expect(calls.length).toBe(2)
    expect((await readThreads(NODE)).threads.find((t) => t.id === soil.id)?.branchOf).toBeUndefined()
    await seed([beds, tomato, soil])
    // A third answer that does not come before the deadline: nothing placed, nothing marked.
    calls = []
    let i = 0
    stub('file', (input) => (++i === 3 ? new Promise<string>((r) => setTimeout(() => r('{"under":1}'), 1_600)) : `{"under":${noOf(input, 'Plan the raised beds')}}`))
    expect(await fileUnderOpen(NODE, soil.id, { deadlineMs: 1_200 })).toBe('unread')
    expect(await stored()).toBe(before)
  })

  it('a failed or late read places nothing, and writes nothing', async () => {
    const beds = thread('Plan the raised beds', {}, 1)
    const soil = thread('Soil for the raised beds', {}, 3)
    await seed([beds, soil])
    const before = await stored()
    stub('file', () => { throw new Error('the model is down') })
    expect(await fileUnderOpen(NODE, soil.id)).toBe('unread')
    stub('file', () => new Promise((r) => setTimeout(() => r('{"under":1}'), 400)))
    expect(await fileUnderOpen(NODE, soil.id, { deadlineMs: 50 })).toBe('unread')
    stub('file', () => 'not an answer')
    expect(await fileUnderOpen(NODE, soil.id)).toBe('unread')
    expect(await stored()).toBe(before)
  })

  it('off (either switch): nothing is read and nothing is written', async () => {
    const beds = thread('Plan the raised beds', {}, 1)
    const soil = thread('Soil for the raised beds', {}, 3)
    await seed([beds, soil])
    const before = await stored()
    stub('file', () => '{"under":1}')
    stub('group', () => '{"groups":[{"threads":[1,2],"root":1}]}')
    for (const s of [{ threads_layers: true, threads_layers_auto: false, threads_agent_files: false }, { threads_layers: false, threads_layers_auto: true, threads_agent_files: false }]) {
      switches = s
      expect(await fileUnderOpen(NODE, soil.id)).toBe('skipped')
      expect(await groupNode(NODE)).toBe('skipped')
    }
    expect(calls).toEqual([])
    expect(await stored()).toBe(before)
  })

  it('read 2 places a group and marks what it judged: the same set is not read twice', async () => {
    const [beds, tomato, soil, mulch, gate] = [thread('Plan the raised beds', {}, 1), thread('Tomato varieties', {}, 2), thread('Soil for the raised beds', {}, 3), thread('Mulch for the raised beds', {}, 4), thread('Fix the gate', {}, 5)]
    await seed([beds, tomato, soil, mulch, gate])
    stub('group', (input) => `{"groups":[{"threads":[${['Plan the raised beds', 'Soil for the raised beds', 'Mulch for the raised beds'].map((t) => noOf(input, t)).join(',')}],"root":${noOf(input, 'Plan the raised beds')},"name":null,"why":"one beds job"}]}`)
    expect(await groupNode(NODE)).toBe('placed')
    const f = await readThreads(NODE)
    expect([soil, mulch].map((t) => f.threads.find((x) => x.id === t.id)?.branchOf?.id)).toEqual([beds.id, beds.id])
    expect([tomato, gate, beds].map((t) => f.threads.find((x) => x.id === t.id)?.branchOf)).toEqual([undefined, undefined, undefined])
    expect(f.threads.every((t) => t.layersRead)).toBe(true)
    expect(await groupNode(NODE)).toBe('skipped')
    // One read: the model asked twice at once, and a third time for the candidate both agreed on.
    expect(calls.length).toBe(3)
  })

  it('a read with no answer marks nothing: it is read again', async () => {
    await seed([thread('Plan the raised beds', {}, 1), thread('Fix the gate', {}, 2)])
    stub('group', () => 'sorry')
    expect(await groupNode(NODE)).toBe('unread')
    expect((await readThreads(NODE)).threads.some((t) => t.layersRead)).toBe(false)
    expect(await groupNode(NODE)).toBe('unread')
    expect(calls.length).toBe(4)
  })
})
