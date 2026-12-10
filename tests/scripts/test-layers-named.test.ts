/**
 * The local layer runs every fast test that names a changed file by its repo path
 * (scripts/test-layers.mjs), whatever its file name and however many tests import the change.
 *
 * 2026-12-10: a land was refused after 16 minutes by a source-reading test that names a changed
 * component through `join(ROOT, '<path>')`. Tests naming a changed file shared the local layer's
 * count cap (60) with the tests importing one, cheapest first, so a change with many importers
 * pushed the namers out; only the ones also read as cheap scan tests came back. In the replay of
 * that change, 12 fast tests naming a changed file were left to the land layer.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
// @ts-expect-error plain .mjs without types
import * as layers from '../../scripts/test-layers.mjs'

const fakeGraph = (importers: Record<string, string[]>) => ({
  testsWithin: (changed: string[]) => new Map(changed.flatMap((c) => (importers[c] ?? []).map((t) => [t, 1] as const))),
})

describe('a fast test naming a changed file', () => {
  // 70 cheap importers fill the count cap before any test that only names the file.
  const importers = Array.from({ length: 70 }, (_, i) => `tests/imp-${String(i).padStart(2, '0')}.test.ts`)
  const namer = 'tests/web/split-share.test.ts'
  const texts: Record<string, string> = {
    [namer]: "const ROOT = join(__dirname, '..', '..')\nconst SRC = readFileSync(join(ROOT, 'web/src/components/garden/Bed.tsx'), 'utf8')",
  }
  const durations: Record<string, number> = { ...Object.fromEntries(importers.map((f, i) => [f, 10 + i])), [namer]: 900 }
  const changed = ['web/src/components/garden/Bed.tsx']
  const opts = {
    universe: [...importers, namer],
    durations,
    graph: fakeGraph({ [changed[0]!]: importers }),
    namedBy: () => new Set([namer]),
    read: (f: string) => texts[f] ?? '',
    opReaders: () => new Map(),
  }

  it('runs in the local layer past the importers count cap, though its name says neither guard nor ratchet', () => {
    // Over SCAN_MAX_MS, so the scan-test route does not bring it either.
    expect(durations[namer]).toBeGreaterThan(layers.SCAN_MAX_MS)
    const plan = layers.localLayer(changed, opts)
    expect(plan.files).toContain(namer)
    expect(plan.why.get(namer)).toBe('names a changed file')
    expect(plan.leftToGate).not.toContain(namer)
    // The importers keep their cap: the cheapest 60 run, the rest go to the land layer.
    expect(plan.files.filter((f: string) => f.startsWith('tests/imp-'))).toEqual(importers.slice(0, 60))
    expect(plan.leftToGate).toEqual(importers.slice(60))
  })

  it('a namer slower than the local layer per-file limit goes to the land layer', () => {
    const plan = layers.localLayer(changed, { ...opts, durations: { ...durations, [namer]: layers.LOCAL_MAX_MS + 1 } })
    expect(plan.files).not.toContain(namer)
    expect(plan.leftToGate).toContain(namer)
  })
})

describe('the real tree (class guard)', () => {
  // The change set of the refused land, as a replay: every fast quick-tier test whose text holds one
  // of these repo paths as a quoted literal runs in the local layer. A new test of that shape that
  // the layer leaves out fails here.
  const changed = [
    'web/src/components/sessions/SessionChatHistory.tsx',
    'web/src/hooks/history-merge.ts',
    'web/src/hooks/useSessionHistory.ts',
    'src/core/org/row-lines.ts',
    'src/web/routes/sessions.ts',
  ]
  const ROOT = path.resolve(__dirname, '../..')

  it('runs every fast test quoting a changed path', () => {
    const durations = layers.readDurations()
    const quoted = (t: string) => changed.some((c) => t.includes(`'${c}'`) || t.includes(`"${c}"`) || t.includes(`\`${c}\``))
    const want = layers.quickUniverse().filter((f: string) => (durations[f] ?? 0) <= layers.LOCAL_MAX_MS && quoted(fs.readFileSync(path.join(ROOT, f), 'utf8')))
    expect(want).toContain('tests/web/tree-split-timeline-share.test.ts')
    const plan = layers.localLayer(changed)
    expect(want.filter((f: string) => !plan.files.includes(f))).toEqual([])
  }, 60_000)
})
