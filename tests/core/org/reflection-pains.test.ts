/**
 * The pain registry (src/core/org/reflection/pains.ts, pain-record.ts): a complaint a node files goes
 * under the pain it repeats or opens a new unowned one, his picture is kept next to the registry, and
 * the nightly note lists what has no rule or test and every guard test not known to pass.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-reflection-pains'))

import { IMAGES_DIR, WALNUT_HOME } from '../../../src/constants.js'
import type { Task } from '../../../src/core/types.js'
import {
  addComplaint, guardRunOf, lacksGenericDefault, normalizePain, painsFileOf, painsMarkdownOf, painsNightlyText, painsReport, renderPains, statusOf,
  reportOf, resolvePainPath, GUARD_RUN_STALE_MS, PAIN_QUOTES_MAX, type PainEntry, type PainReport,
} from '../../../src/core/org/reflection/pains.js'
import { readPains, updatePains, writeGuardRun, readGuardRun } from '../../../src/core/org/reflection/pains-store.js'
import { fileComplaint, importPains } from '../../../src/core/org/reflection/pain-record.js'

const NOW = Date.parse('2026-11-19T20:00:00Z')
const iso = (minAgo: number) => new Date(NOW - minAgo * 60_000).toISOString()
const vp = { id: 'vp-marina', title: 'Marina VP', project: 'Marina', org_role: 'lead', phase: 'IN_PROGRESS', session_id: 'sess-vp' } as Task
const worker = { id: 'w-1', title: 'Upgrade the dock page', project: 'Marina', phase: 'IN_PROGRESS', session_id: 'sess-1' } as Task

const report = (over: Partial<PainReport> = {}): PainReport => ({
  sameAs: '', title: 'Cards lose their reply', scope: 'all_users', kind: 'regression',
  quote: { at: iso(10), text: 'the reply under the card used to show', taskId: worker.id }, rootCause: 'The layout change dropped it.',
  owner: { taskId: worker.id, title: worker.title }, ...over,
})

beforeEach(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  await fs.mkdir(WALNUT_HOME, { recursive: true })
})

describe('the registry', () => {
  it('a complaint opens a new unowned pain, and one that repeats it is added to it', () => {
    const first = addComplaint([], report())
    expect(first.isNew).toBe(true)
    expect(first.entries[0]).toMatchObject({ title: 'Cards lose their reply', status: 'unowned', count: 1, owner: { taskId: worker.id } })
    const again = addComplaint(first.entries, report({ sameAs: first.id, quote: { at: iso(5), text: 'it is gone again' } }))
    expect(again).toMatchObject({ isNew: false, id: first.id })
    expect(again.entries).toHaveLength(1)
    expect(again.entries[0]).toMatchObject({ count: 2, lastAt: iso(5) })
  })

  it('the same words twice (a thread message and its task) count once, and only the newest quotes are kept', () => {
    let { entries, id } = addComplaint([], report())
    entries = addComplaint(entries, report({ sameAs: id })).entries
    expect(entries[0].count).toBe(1)
    for (let i = 0; i < PAIN_QUOTES_MAX + 3; i++) entries = addComplaint(entries, report({ sameAs: id, quote: { at: iso(9 - i), text: `again ${i}` } })).entries
    expect(entries[0].quotes).toHaveLength(PAIN_QUOTES_MAX)
    expect(entries[0].quotes.at(-1)!.text).toBe(`again ${PAIN_QUOTES_MAX + 2}`)
  })

  it('no rule or no test reads unowned whatever status was written', () => {
    const base = { status: 'live' as const }
    expect(statusOf({ ...base })).toBe('unowned')
    expect(statusOf({ ...base, rule: { where: 'docs/x.md', text: '' } })).toBe('unowned')
    expect(statusOf({ ...base, rule: { where: 'docs/x.md', text: '' }, test: { file: 'tests/x.test.ts', name: 'x' } })).toBe('live')
  })

  it('a guard outside this repo counts as the test, and a rule no code can guard is rule only (2026-11-28, Walnut VP)', () => {
    const rule = { where: '~/.claude/skills/x/SKILL.md', text: 'r' }
    expect(statusOf({ status: 'live', rule, test: { file: '~/.claude/skills/x/tests/test_x.py', name: 'test_x' }, guard: { kind: 'external', host: 'devbox' } })).toBe('live')
    expect(statusOf({ status: 'live', rule, guard: { kind: 'audit', by: 'the daily reflection audit' } })).toBe('rule_only')
    // No rule is unowned, audit or not; rule_only written with a test of its own reads live.
    expect(statusOf({ status: 'live', guard: { kind: 'audit' } })).toBe('unowned')
    expect(statusOf({ status: 'rule_only', rule, test: { file: 'tests/x.test.ts', name: 'x' } })).toBe('live')
    const e = normalizePain({ id: 'pn-g', title: 'T', rule, test: { file: '/w/plugin/tests/a.test.ts', name: 'a' }, guard: { kind: 'external', host: 'devbox', repo: '/w/plugin', how: 'bun x vitest run', extra: 1 } })!
    expect(e.guard).toEqual({ kind: 'external', host: 'devbox', repo: '/w/plugin', how: 'bun x vitest run' })
    expect(normalizePain({ id: 'pn-h', title: 'T', guard: { kind: 'other' } })!.guard).toBeUndefined()
    const md = renderPains('Marina VP', [{ ...e, status: 'live' }, { ...e, id: 'pn-a', test: undefined, guard: { kind: 'audit', by: 'Reflection VP' }, status: 'live' }],
      { schemaVersion: 1, at: iso(1), results: { 'pn-g': { result: 'external', detail: 'found on devbox, not run' } } })
    expect(md).toContain('/w/plugin/tests/a.test.ts "a" (outside this repo, on devbox, in /w/plugin; run: bun x vitest run) (last run: external, found on devbox, not run)')
    expect(md).toContain('## Rule only')
    expect(md).toContain('- Guard: the daily reflection audit (Reflection VP); no test is asked')
    // An external guard found where it lives is no problem for the nightly note; one not found there is.
    const r = painsReport([{ ...e, status: 'live' }], { schemaVersion: 1, at: new Date().toISOString(), results: { 'pn-g': { result: 'external' } } }, Date.now())
    expect(r.guards).toEqual([])
    expect(guardRunOf({ at: iso(1), results: { 'pn-g': { result: 'external' } } })!.results['pn-g'].result).toBe('external')
  })

  it('a hand-edited entry reads back with what is malformed left out', () => {
    expect(normalizePain({ title: 'no id' })).toBeNull()
    const e = normalizePain({ id: 'pn-1', title: 'T', status: 'done', scope: 'everyone', test: { file: 'tests/x.ts' }, quotes: [{ at: iso(1), text: 'w' }, { text: 'no time' }] })!
    expect(e).toMatchObject({ status: 'unowned', scope: 'all_users', count: 1 })
    expect(e.test).toBeUndefined()
    expect(e.quotes).toHaveLength(1)
  })

  it('the Markdown lists unowned pains first, with his words, the rule, the test and the owner', () => {
    const owned: PainEntry = { ...addComplaint([], report({ title: 'Owned pain' })).entries[0], id: 'pn-owned', status: 'live', rule: { where: 'docs/a.md', text: 'Keep it.' }, test: { file: 'tests/a.test.ts', name: 'keeps it' } }
    const open = addComplaint([], report()).entries[0]
    const md = renderPains('Marina VP', [owned, open], { schemaVersion: 1, at: iso(1), results: { 'pn-owned': { result: 'passed' } } })
    expect(md.indexOf('## Unowned')).toBeLessThan(md.indexOf('## Live'))
    expect(md).toContain('His words')
    expect(md).toContain('tests/a.test.ts "keeps it" (last run: passed)')
    expect(md).toContain(`Owner: ${worker.title} (${worker.id})`)
  })
})

describe('what the registry flags', () => {
  it('a pain every user meets lacks a generic default unless its rule is in the product\'s own code', () => {
    const all = { scope: 'all_users' as const }
    expect(lacksGenericDefault({ ...all, rule: { where: 'USER.md: How to respond', text: '' } })).toBe(true)
    expect(lacksGenericDefault({ ...all, rule: { where: '/x/guidance.md line 3', text: '' } })).toBe(true)
    expect(lacksGenericDefault({ ...all, rule: { where: '.claude/skills/ui/SKILL.md rule 4', text: '' } })).toBe(true)
    expect(lacksGenericDefault({ ...all, rule: { where: 'src/core/team-charter.ts line 58; USER.md', text: '' } })).toBe(false)
    expect(lacksGenericDefault({ ...all, rule: { where: '/x/walnut/src/core/a.ts', text: '' } })).toBe(false)
    expect(lacksGenericDefault({ ...all, rule: { where: 'web/src/AGENTS.md', text: '' } })).toBe(true)
    expect(lacksGenericDefault({ ...all, rule: { where: 'src/core/AGENTS.md', text: '' } })).toBe(true)
    expect(lacksGenericDefault({ scope: 'only_him', rule: { where: 'USER.md', text: '' } })).toBe(false)
    expect(lacksGenericDefault({ ...all })).toBe(false)
  })

  it('a guard run with no time, or a result it does not know, is read as nothing', () => {
    expect(guardRunOf({ results: {} })).toBeNull()
    expect(guardRunOf({ at: 'soon', results: {} })).toBeNull()
    expect(guardRunOf({ at: iso(1), results: { a: { result: 'passed' }, b: { result: 'great' } } })!.results).toEqual({ a: { result: 'passed' } })
  })
})

describe('the nightly report of the registry', () => {
  const guarded = (id: string): PainEntry => ({ ...addComplaint([], report({ title: id })).entries[0], id, status: 'live', rule: { where: 'docs/a.md', text: '' }, test: { file: `tests/${id}.test.ts`, name: id } })

  it('every guard test is reported when no run is known, or the last one is stale', () => {
    const e = [guarded('pn-a'), guarded('pn-b')]
    expect(painsReport(e, null, NOW).guards.map((g) => g.result)).toEqual(['stale', 'stale'])
    const old = { schemaVersion: 1 as const, at: new Date(NOW - GUARD_RUN_STALE_MS - 1).toISOString(), results: { 'pn-a': { result: 'passed' as const }, 'pn-b': { result: 'passed' as const } } }
    expect(painsReport(e, old, NOW).guards).toHaveLength(2)
  })

  it('a fresh run reports only the tests that did not pass (a browser spec CI runs is fine)', () => {
    const e = [guarded('pn-a'), guarded('pn-b'), guarded('pn-c'), guarded('pn-d')]
    const run = { schemaVersion: 1 as const, at: iso(60), results: { 'pn-a': { result: 'passed' as const }, 'pn-b': { result: 'failed' as const, detail: 'expected 1' }, 'pn-c': { result: 'ci_only' as const } } }
    const r = painsReport(e, run, NOW)
    expect(r.guards.map((g) => [g.entry.id, g.result])).toEqual([['pn-b', 'failed'], ['pn-d', 'not_run']])
    const text = painsNightlyText('/x/pains.json', r, run)
    expect(text).toContain('Guard test failed for pn-b')
    expect(text).toContain('Guard test not run for pn-d')
  })

  it('a run that passed is counted in the registry header, and in the nightly note when it has something else to say (2026-11-24 audit)', () => {
    const e = [guarded('pn-a'), guarded('pn-b'), guarded('pn-c'), { ...guarded('pn-d'), status: 'unowned' as const, rule: undefined }]
    const run = { schemaVersion: 1 as const, at: iso(60), commit: '7ce6c8fef717d3201d38', results: { 'pn-a': { result: 'passed' as const }, 'pn-b': { result: 'passed' as const }, 'pn-c': { result: 'ci_only' as const }, 'pn-d': { result: 'passed' as const } } }
    const text = painsNightlyText('/x/pains.json', painsReport(e, run, NOW), run)
    expect(text).toContain(`Guard tests ran ${run.at} on 7ce6c8fef717: 3 passed, 1 ci only.`)
    // Alone, a passing run wakes nobody.
    expect(painsNightlyText('/x/pains.json', painsReport(e.slice(0, 3), run, NOW), run)).toBe('')
    expect(renderPains('Walnut VP', e, run)).toContain(`Guard tests last run: ${run.at} on 7ce6c8fef717: 3 passed, 1 ci only.`)
  })

  it('nothing to report is no text', () => {
    expect(painsNightlyText('/x', painsReport([], null, NOW), null)).toBe('')
  })

})

describe('the registry is never written over what it cannot read', () => {
  const seed = async (text: string) => {
    await fs.mkdir(path.dirname(painsFileOf(vp.id)), { recursive: true })
    await fs.writeFile(painsFileOf(vp.id), text)
  }
  const one = () => addComplaint([], report()).entries[0]

  it('a pains.json that does not parse refuses the write and is left as it is', async () => {
    const broken = `{"schemaVersion":1,"entries":[${JSON.stringify(one())},]}`
    await seed(broken)
    await expect(updatePains(vp.id, 'Marina VP', (e) => [...e, one()], NOW)).rejects.toThrow(/not changed: it is not valid JSON/)
    expect(await fs.readFile(painsFileOf(vp.id), 'utf-8')).toBe(broken)
  })

  it('a file a newer release wrote is refused too, never downgraded', async () => {
    await seed(JSON.stringify({ schemaVersion: 2, entries: [one()] }))
    await expect(updatePains(vp.id, 'Marina VP', (e) => e, NOW)).rejects.toThrow(/newer Walnut/)
  })

  it('fields this release does not read, and entries it cannot read, are kept', async () => {
    const e = { ...one(), severity: 'high', tests: [{ file: 'a' }] }
    const odd = { title: 'no id', quotes: [{ at: iso(1), text: 'his words' }] }
    await seed(JSON.stringify({ schemaVersion: 1, entries: [e, odd] }))
    await updatePains(vp.id, 'Marina VP', (x) => x.map((p) => ({ ...p, note: 'seen' })), NOW)
    const back = JSON.parse(await fs.readFile(painsFileOf(vp.id), 'utf-8'))
    expect(back.entries[0]).toMatchObject({ severity: 'high', tests: [{ file: 'a' }], note: 'seen' })
    expect(back.entries[1]).toEqual(odd)
  })

  it('a known field cleared stays cleared (the written-over copy never brings it back)', async () => {
    await seed(JSON.stringify({ schemaVersion: 1, entries: [{ ...one(), test: { file: 'tests/a.test.ts', name: 'a' } }] }))
    await updatePains(vp.id, 'Marina VP', (x) => x.map(({ test: _t, ...p }) => p), NOW)
    expect((await readPains(vp.id))[0].test).toBeUndefined()
  })

  it('guard runs written at once all land, and the last is the one kept', async () => {
    await seed(JSON.stringify({ schemaVersion: 1, entries: [one()] }))
    const runs = [1, 2, 3].map((i) => ({ schemaVersion: 1 as const, at: iso(10 - i), results: { x: { result: 'passed' as const, detail: String(i) } } }))
    const done = await Promise.allSettled(runs.map((r) => writeGuardRun(vp.id, 'Marina VP', r, NOW)))
    expect(done.map((d) => d.status)).toEqual(['fulfilled', 'fulfilled', 'fulfilled'])
    expect((await readGuardRun(vp.id))?.results.x.detail).toMatch(/^[123]$/)
    expect((await fs.readdir(path.dirname(painsFileOf(vp.id)))).filter((f) => f.endsWith('.tmp'))).toEqual([])
  })
})

describe('an import into a registry that cannot be read', () => {
  it('an import is refused before any picture is copied', async () => {
    await fs.mkdir(path.dirname(painsFileOf(vp.id)), { recursive: true })
    await fs.writeFile(painsFileOf(vp.id), '{ broken')
    const pic = path.join(IMAGES_DIR, '1795-imp.png')
    await fs.mkdir(IMAGES_DIR, { recursive: true })
    await fs.writeFile(pic, 'png')
    const entry = { ...addComplaint([], report()).entries[0], quotes: [{ at: iso(1), text: 'x', images: [pic] }] }
    await expect(importPains(vp.id, 'Marina VP', [entry], NOW)).rejects.toThrow(/not changed/)
    expect(await fs.stat(path.join(path.dirname(painsFileOf(vp.id)), 'pains', 'images')).then(() => true, () => false)).toBe(false)
  })
})

describe('a complaint the node files', () => {
  it('opens a pain with his picture kept beside it, and the next one lands on it', async () => {
    const pic = path.join(IMAGES_DIR, 'card.png')
    await fs.mkdir(IMAGES_DIR, { recursive: true })
    await fs.writeFile(pic, 'png')
    const first = reportOf({ title: 'Cards lose their reply', quote: { at: iso(10), text: 'it used to show', taskId: worker.id, images: [pic] }, owner: { taskId: worker.id, title: worker.title } })!
    const a = await fileComplaint(vp.id, 'Marina VP', first, NOW)
    expect(a.isNew).toBe(true)
    expect(await fileComplaint(vp.id, 'Marina VP', reportOf({ same_as: a.id, title: 'again', quote: { at: iso(2), text: 'gone again' } })!, NOW)).toEqual({ id: a.id, isNew: false })
    const [e] = await readPains(vp.id)
    expect(e).toMatchObject({ title: 'Cards lose their reply', count: 2, status: 'unowned', owner: { taskId: worker.id } })
    expect(await fs.readFile(resolvePainPath(vp.id, e.quotes[0].images![0]), 'utf-8')).toBe('png')
  })

  it('needs a title and his words with their time', () => {
    for (const bad of [null, {}, { title: 'x' }, { title: 'x', quote: { at: 'soon', text: 'y' } }, { quote: { at: iso(1), text: 'y' } }]) expect(reportOf(bad)).toBeNull()
  })
})

describe('his pictures', () => {
  const pain = (id: string, image: string): PainEntry => ({ ...addComplaint([], report()).entries[0], id, quotes: [{ at: iso(1), text: id, images: [image] }] })

  it('two pictures of the same name stay two, and a pain already there is not copied again', async () => {
    for (const [dir, body] of [['x1', 'AAA'], ['x2', 'BBB']]) {
      await fs.mkdir(path.join(IMAGES_DIR, dir), { recursive: true })
      await fs.writeFile(path.join(IMAGES_DIR, dir, 'screenshot.png'), body)
    }
    await importPains(vp.id, 'Marina VP', [pain('pn-i1', path.join(IMAGES_DIR, 'x1', 'screenshot.png')), pain('pn-i2', path.join(IMAGES_DIR, 'x2', 'screenshot.png'))], NOW)
    const [a, b] = await readPains(vp.id)
    expect(await fs.readFile(resolvePainPath(vp.id, a.quotes[0].images![0]), 'utf-8')).toBe('AAA')
    expect(await fs.readFile(resolvePainPath(vp.id, b.quotes[0].images![0]), 'utf-8')).toBe('BBB')
    await fs.writeFile(path.join(IMAGES_DIR, 'x1', 'screenshot.png'), 'CHANGED')
    expect(await importPains(vp.id, 'Marina VP', [pain('pn-i1', path.join(IMAGES_DIR, 'x1', 'screenshot.png'))], NOW)).toMatchObject({ kept: ['pn-i1'] })
    expect(await fs.readFile(resolvePainPath(vp.id, (await readPains(vp.id))[0].quotes[0].images![0]), 'utf-8')).toBe('AAA')
  })

  it('a picture outside Walnut\'s own places is not copied, only its path kept', async () => {
    const outside = path.join(WALNUT_HOME, '..', `elsewhere-${process.pid}.png`)
    await fs.writeFile(outside, 'x')
    await importPains(vp.id, 'Marina VP', [pain('pn-o', outside)], NOW)
    expect((await readPains(vp.id))[0].quotes[0].images).toEqual([outside])
    await fs.rm(outside, { force: true })
  })
})

