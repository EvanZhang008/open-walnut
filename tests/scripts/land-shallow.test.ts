/**
 * The shallow test of a land (scripts/land-shallow.mjs): which guards it takes for a change, and which of
 * their failures it holds against the land.
 */
import { describe, expect, it } from 'vitest'
import { guardsOf, landsOwn } from '../../scripts/land-shallow.mjs'
import { rankGuards, wordsOf, wordsSought } from '../../scripts/lib/guard-rank.mjs'
import { readsOf } from '../../scripts/test-layers.mjs'

const files: Record<string, string> = {
  'tests/core/whole-src-ratchet.test.ts': "readdirSync(join(ROOT, 'src'))",
  'tests/core/sessions-folder-guard.test.ts': "readdirSync('src/core/sessions')",
  'tests/web/pages-ratchet.test.ts': "readdirSync('web/src')",
  'tests/web/helper-walk-ratchet.test.ts': "import { walk, WEB } from '../helpers/pages'\nreadFileSync('web/src/a.css'); walk(WEB)",
  'tests/web/template-guard.test.ts': "readFileSync(`${process.cwd()}/web/src/pages/${f}`)",
  'tests/core/slow-ratchet.test.ts': "readdirSync(join(ROOT, 'src'))",
  'tests/core/lonely-ratchet.test.ts': "readdirSync(join(ROOT, 'src'))",
  'tests/core/staged.test.ts': "vi.mock('../../src/x.js'); readFileSync('src/core/sessions/a.ts')",
  'tests/core/untimed.test.ts': "readFileSync('src/core/sessions/a.ts')",
  'tests/core/table.test.ts': "readFileSync('src/core/sessions/a.ts')",
  'tests/core/plain.test.ts': "import { x } from '../../src/core/x.js'",
  'tests/helpers/pages.ts': "export const WEB = path.join(ROOT, 'web/src')\n\nexport const DOCS = 'docs/a'\n\nexport function walk(dir: string) { return readdirSync(dir) }\n",
}
const reach = (...changed: string[]) => guardsOf(changed, {
  universe: Object.keys(files).filter((f) => f.endsWith('.test.ts')), durations: {}, times: { 'tests/core/slow-ratchet.test.ts': 90, 'tests/core/staged.test.ts': 1, 'alone:tests/core/lonely-ratchet.test.ts': 1, 'tests/core/table.test.ts': 1 },
  read: (f: string) => { if (!(f in files)) throw new Error(f); return files[f] },
}).map((g: { file: string }) => g.file)

describe('the guards that read a change', () => {
  it('are those over its folder and over the whole tree, never one too slow to run beside the lint, one that fails beside others, one with mocks of its own, or an unnamed one of unknown time', () => {
    expect(reach('src/core/sessions/a.ts')).toEqual(['tests/core/whole-src-ratchet.test.ts', 'tests/core/sessions-folder-guard.test.ts', 'tests/core/table.test.ts'])
    expect(reach('docs/a.md')).toEqual([])
  })

  it('one that names its folder in a template, or only in the helper it walks with, is among them', () => {
    expect(reach('web/src/pages/A.tsx')).toEqual(['tests/web/pages-ratchet.test.ts', 'tests/web/helper-walk-ratchet.test.ts', 'tests/web/template-guard.test.ts'])
    // Of the helper, only what the guard imports.
    const f = 'tests/web/helper-walk-ratchet.test.ts'
    expect(readsOf(f, files[f], (p: string) => files[p])).toEqual(['web/src/a.css', 'web/src'])
  })
})

describe('the order they run in', () => {
  const g = (file: string, text: string, seconds = 1, red = 0) => ({ file, text, seconds, red })
  const diff = ['+++ b/src/core/x.ts', '+  await rmSync(folder, { recursive: true }); return state', '-  old()'].join('\n')

  it('puts the one that looks for a rare word of the diff before one whose words every change holds', () => {
    const recent = [wordsOf('+return state'), wordsOf('+state = 1; return'), wordsOf('+return')]
    const order = rankGuards([g('common', "x.match(/return/); 'state'"), g('sought', '/\\brmSync\\(/.test(line)'), g('none', "'other'")], { diff, recent, budgetS: 100 })
    expect(order).toEqual(['sought', 'common', 'none'])
  })

  it('puts one that was red before first, and stops where the time is spent', () => {
    const list = [g('a', "'other'", 5), g('b', "'other'", 5, 2), g('c', "'other'", 1)]
    expect(rankGuards(list, { diff, recent: [], budgetS: 6 })).toEqual(['b', 'c'])
  })

  it('reads the words of its regular expressions and strings, never of its comments', () => {
    expect([...wordsSought("// writeFile in a comment\nconst R = /\\bappendFile(Sync)?\\(/\nexpect(readdirSync(join(ROOT, 'docker')))")]).toEqual(expect.arrayContaining(['appendFile', 'Sync', 'docker']))
    expect(wordsSought('// writeFile in a comment').size).toBe(0)
  })
})

describe('what is held against the land', () => {
  const r = (file: string, test: string) => ({ file, test, error: '' })
  it('is what fails with it and passed on its base', () => {
    const own = landsOwn([r('a.test.ts', 'one'), r('a.test.ts', 'two'), r('b.test.ts', 'one')], { red: [r('a.test.ts', 'two')], passed: [r('a.test.ts', 'one'), r('b.test.ts', 'one')] })
    expect(own.map((x) => `${x.file} ${x.test}`)).toEqual(['a.test.ts one', 'b.test.ts one'])
  })
  it('is what it wrote itself: a file the base lacks, or a test in a file that is green there', () => {
    const base = { red: [], passed: [r('a.test.ts', 'one')] }
    expect(landsOwn([r('a.test.ts', 'new'), r('new.test.ts', 'one')], base, ['new.test.ts'])).toHaveLength(2)
  })
  it('is nothing that ran out of time', () => {
    expect(landsOwn([{ ...r('a.test.ts', 'one'), error: 'Hook timed out in 15000ms.\nIf this is a long-running hook' }], { red: [], passed: [r('a.test.ts', 'one')] })).toEqual([])
  })
  it('is nothing the base could not answer for: a file that fails whole there, one with no result, a new name in a red file', () => {
    expect(landsOwn([r('a.test.ts', 'one'), r('b.test.ts', 'one'), r('c.test.ts', 'renamed')],
      { red: [r('a.test.ts', '<file failed outside its tests>'), r('c.test.ts', 'old name')], passed: [r('c.test.ts', 'other')] })).toEqual([])
  })
})
