/**
 * Every import of a module a vi.mock factory replaces gets the mock, however many start at once.
 *
 * 2026-12-14: tests/core/subagents/subagent-on-host.test.ts failed now and then because
 * src/core/subagents/on-host.ts loads its dependencies with dynamic import(), and two of them
 * started together reached one mocked module. vitest 3.2.4's mocker (requestWithMock in
 * dist/chunks/execute.*.js) marks "inside this mock's factory" by pushing the mock's id onto the
 * importer's import stack, and vite-node keeps ONE such stack per importing module. While the
 * first import waited for the factory, a second import from the same module saw the mark, took
 * itself for a load from inside the factory, and got the REAL module (vitest's own comment
 * there: "this will not work if user does Promise.all(import(), import())"). It happened even
 * when the mock had loaded long before, as the mark stays up across an await. The patch
 * (patches/vitest@3.2.4.patch) never marks a shared stack: a load whose factory already returned
 * gets the mock from the cache, one that comes while the factory runs waits for that same run,
 * and only a load made from inside the factory itself (tracked with AsyncLocalStorage, which
 * follows that one async chain) still reaches the real module, as importOriginal needs.
 *
 * Inside a factory still running, the patched vitest executor leaves the module runner's older cycle
 * rules to decide whether an import waits (VitestExecutor.waitsOnImporter, patches/vitest@3.2.4.patch).
 * The runner's walk (patches/vite-node@3.2.4.patch waitsOnImporter) starts at the test file, whose
 * code the factory is, so it never sees a module waiting on the factory and would wait forever.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { loadApart, loadTogether } from '../fixtures/mock-race/loader.js'

const seenInsideFactory = vi.hoisted(() => [] as string[])
const cycleSeenInsideFactory = vi.hoisted(() => [] as string[])

vi.mock('../fixtures/mock-race/target.js', async (importOriginal: () => Promise<{ kind: string }>) => {
  const actual = await importOriginal()
  seenInsideFactory.push(`importOriginal:${actual.kind}`)
  // A lazy load from inside the factory, through the same source module the tests load with:
  // it reaches the real module, and never waits for the factory it runs in.
  const loader = await import('../fixtures/mock-race/loader.js')
  seenInsideFactory.push(`loader:${(await loader.loadTogether(1))[0]}`)
  // Long enough that every import started together arrives while the factory still runs.
  await new Promise((resolve) => setTimeout(resolve, 20))
  return { ...actual, kind: 'mock' }
})

vi.mock('../fixtures/mock-race/factory-cycle-gate.js', async () => {
  // factory-cycle-x.ts is still being evaluated: it waits on factory-cycle-m.ts, which waits on this factory.
  const x = await import('../fixtures/mock-race/factory-cycle-x.js')
  cycleSeenInsideFactory.push(`read ${x.fromX}`)
  return { gateKind: 'mock' }
})

describe('concurrent imports of a factory-mocked module', () => {
  it('imports started together before the mock first loaded all get the mock', async () => {
    expect(await loadTogether(3)).toEqual(['mock', 'mock', 'mock'])
    expect(seenInsideFactory).toEqual(['importOriginal:real', 'loader:real'])
  })

  it('imports started together after the mock loaded all get the mock', async () => {
    expect(await loadTogether(3)).toEqual(['mock', 'mock', 'mock'])
    expect(await loadTogether(2)).toEqual(['mock', 'mock'])
  })

  it('imports started a few milliseconds apart all get the mock', async () => {
    expect(await loadApart(0)).toEqual(['mock', 'mock'])
    expect(await loadApart(5)).toEqual(['mock', 'mock'])
    expect(await loadApart(20)).toEqual(['mock', 'mock'])
  })

  it('the factory ran once', () => {
    expect(seenInsideFactory).toEqual(['importOriginal:real', 'loader:real'])
  })
})

describe('an import from a running factory of a module that waits on that factory', () => {
  // Without the executor's waitsOnImporter: 'pending', and factory-cycle-x.ts never loads.
  it('gets its partial exports when the module imports one of its own importers, as before the walk', async () => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const within = await Promise.race([
      import('../fixtures/mock-race/factory-cycle-x.js').then((x) => x.both()),
      new Promise<string>((resolve) => { timer = setTimeout(() => resolve('pending'), 1_000) }),
    ])
    clearTimeout(timer)
    expect(within).toBe('xmmock')
    // Its partial exports: the export is not set before the module's body ran.
    expect(cycleSeenInsideFactory).toEqual(['read undefined'])
  })
})

describe('the vitest mocker patch', () => {
  it('is pinned to the installed vitest: an upgrade re-checks the race above before it lands', () => {
    const root = join(__dirname, '..', '..')
    const installed = JSON.parse(readFileSync(join(root, 'node_modules', 'vitest', 'package.json'), 'utf8')).version
    const patched = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).patchedDependencies ?? {}
    expect(patched[`vitest@${installed}`], `vitest ${installed} has no entry in package.json patchedDependencies: port patches/vitest@3.2.4.patch (see this file's header) and keep this test green`).toBe(`patches/vitest@${installed}.patch`)
  })
})
