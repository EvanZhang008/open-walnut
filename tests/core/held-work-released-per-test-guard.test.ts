/**
 * Work a test holds on purpose (a read it hangs, a write it parks, a dial it keeps on a dead link) is
 * let go at that test's own end.
 *
 * tests/setup/kept-work-end.ts waits out every kind of kept work after EACH test (8 s at most). A
 * test that hangs a kept read and lets it go only later ends with the read still held, and the
 * teardown fails it:
 *  - 2026-12-18, tests/e2e/reply-card-slow-answers.test.ts was red on main CI (run 50195105042) and
 *    in 3 of 3 runs on trunk ("kept work still ran 8000 ms after this test ended: turnEndReads x2")
 *    once the turn-end reads became kept work: its list of held reads went only in an afterAll.
 *  - 2026-12-18, tests/e2e/cloud-follow-up-thread-e2e.test.ts ("turnEndReads x1", 3 of 3 by itself):
 *    its rig holds the Mac's redial while the link is down, and a Threads page's answer read joined
 *    that redial; the link, and so the hold, came back only in the next test.
 *
 * Two shapes, each let go in an afterEach:
 *  - a list of held work let go by calling each entry (`for (const go of slow.release.splice(0)) go()`);
 *  - a hold a helper or a mock parks outside any test, in a file-level resolver its code awaits
 *    (`await new Promise((r) => { release = r })`, or a stored promise it awaits): the afterEach
 *    lets it go (calls or reads the resolver, not only clears it). A line that parks a signal the
 *    tests wait on, not a hold, says so: `// held-work-ok: <why>`.
 */
import { describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(__dirname, '../..')

/** Every `<name>(...)` call in `src` (name one of `names`, chains like `it.each(x)(` included), by bracket count. */
function calls(src: string, names: string): Array<{ start: number; end: number; text: string }> {
  const out: Array<{ start: number; end: number; text: string }> = []
  for (const m of src.matchAll(new RegExp(`(?<![\\w.$])(?:${names})(?:\\.\\w+)*(?:\\([^()]*\\))?\\(`, 'g'))) {
    let depth = 0
    let i = m.index + m[0].length - 1
    for (; i < src.length; i++) {
      if (src[i] === '(') depth++
      else if (src[i] === ')' && --depth === 0) break
    }
    out.push({ start: m.index, end: i, text: src.slice(m.index, i + 1) })
  }
  return out
}

/** The bodies of every `<hook>(` call in `src` (strings and comments are rare enough here). */
function hookBodies(src: string, hook: 'afterEach' | 'afterAll'): string[] {
  return calls(src, hook).map((c) => c.text)
}

/** The held-work lists a piece of code lets go: `for (const go of <list>.splice(0)) go()`. */
export function releasedLists(code: string): string[] {
  const out = new Set<string>()
  for (const m of code.matchAll(/for \(const (\w+) of ([\w.$]+)\.splice\(0\)\)\s*\{?\s*\1\(\)/g)) out.add(m[2])
  return [...out]
}

/** The lists `src` lets go in an afterAll and in no afterEach. */
export function heldPastTheTest(src: string): string[] {
  const each = new Set(hookBodies(src, 'afterEach').flatMap(releasedLists))
  return hookBodies(src, 'afterAll').flatMap(releasedLists).filter((l) => !each.has(l))
}

const PARK = /(await\s+|([\w.$]+)\s*=\s*)?new Promise(?:<[^>]*>)?\(\s*\(?\s*(\w+)\s*(?:,\s*\w+\s*)?\)?\s*=>\s*\{?\s*([\w.$]+)\s*=\s*\3\b/g
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * The resolvers of holds `src` parks outside any test or hook (a helper, a mock) in a file-level
 * name, which no afterEach lets go. A hold: the promise is awaited where it is made, or stored and
 * awaited outside the tests (the tests awaiting it make it a signal).
 */
export function parkedPastTheTest(src: string): string[] {
  const fileLevel = new Set([...src.matchAll(/^(?:export\s+)?(?:let|const|var)\s+(\w+)/gm)].map((m) => m[1]))
  const blocks = calls(src, 'it|test|beforeEach|beforeAll|afterEach|afterAll')
  const inBlock = (i: number) => blocks.some((b) => b.start <= i && i <= b.end)
  const each = blocks.filter((b) => b.text.startsWith('afterEach'))
  const out = new Set<string>()
  for (const m of src.matchAll(PARK)) {
    const resolver = m[4]!
    if (!fileLevel.has(resolver.split('.')[0]!) || inBlock(m.index)) continue
    const lineEnd = src.indexOf('\n', m.index)
    if (/\/\/\s*held-work-ok:\s*\S/.test(src.slice(m.index, lineEnd < 0 ? undefined : lineEnd))) continue
    const stored = m[2]
    const hold = !!m[1]?.startsWith('await')
      || (!!stored && [...src.matchAll(new RegExp(`await\\s+${esc(stored)}(?![\\w$])`, 'g'))].some((w) => !inBlock(w.index)))
    if (!hold) continue
    // Let go: named in an afterEach other than by an assignment to it (`release = null` drops a hold, it lets nothing go).
    const named = new RegExp(`(?<![\\w$.])${esc(resolver)}(?![\\w$])(?!\\s*=[^=])`)
    if (!each.some((b) => named.test(b.text))) out.add(resolver)
  }
  return [...out]
}

describe('held work is let go at its test\'s end', () => {
  it('the check sees the shape and its cure', () => {
    const held = 'const slow = { release: [] }\nafterAll(async () => {\n  slow.ms = 0\n  for (const go of slow.release.splice(0)) go()\n})\n'
    expect(heldPastTheTest(held)).toEqual(['slow.release'])
    const cured = 'afterEach(() => {\n  for (const go of slow.release.splice(0)) go()\n})\nafterAll(async () => {\n  for (const go of slow.release.splice(0)) go()\n})\n'
    expect(heldPastTheTest(cured)).toEqual([])
    expect(heldPastTheTest('afterEach(() => { for (const release of releases.splice(0)) release(); })')).toEqual([])
    // A list of directories removed in afterAll is cleanup, not held work: nothing is called.
    expect(heldPastTheTest('afterAll(() => { for (const d of dirs.splice(0)) fs.rmSync(d) })')).toEqual([])
  })

  it('the check sees a hold a helper parks, and its cure', () => {
    // The rig of cloud-follow-up-thread-e2e before the cure: a redial awaits the link, which only a later test brings back.
    const rig = 'const link = { up: true, back: null, whenUp: Promise.resolve() }\nfunction setLink(up) {\n  if (up) { link.back?.() }\n  else link.whenUp = new Promise((r) => { link.back = r })\n}\nconn.reconnect = async () => { if (!link.up) await link.whenUp }\nit(\'a\', () => { setLink(false) })\nit(\'b\', () => { setLink(true) })\n'
    expect(parkedPastTheTest(rig)).toEqual(['link.back'])
    expect(parkedPastTheTest(`${rig}afterEach(() => { link.back?.() })\n`)).toEqual([])
    // A mock that parks the code it stands in for, let go only in an afterAll or only cleared.
    const mock = 'let release = null\nvi.mock(\'x\', () => ({ run: async () => { await new Promise((r) => { release = r }) } }))\n'
    expect(parkedPastTheTest(`${mock}afterAll(() => { release?.() })\n`)).toEqual(['release'])
    expect(parkedPastTheTest(`${mock}afterEach(() => { release = null })\n`)).toEqual(['release'])
    expect(parkedPastTheTest(`${mock}afterEach(() => { const r = release; release = null; r?.() })\n`)).toEqual([])
    // Parked inside a test: that test lets it go itself. A signal the tests await is no hold.
    expect(parkedPastTheTest('let go\nit(\'a\', async () => { const p = new Promise((r) => { go = r }); go() })\n')).toEqual([])
    expect(parkedPastTheTest('let seen\nlet reached\nfunction arm() { reached = new Promise((r) => { seen = r }) }\nit(\'a\', async () => { arm(); await reached })\n')).toEqual([])
    expect(parkedPastTheTest('let mark\nconst m = async () => { await new Promise((r) => { mark = r }) } // held-work-ok: a signal\n')).toEqual([])
  })

  it('no test file lets held work go only after its test', () => {
    const files = execFileSync('git', ['ls-files', '-z', 'tests'], { cwd: ROOT, encoding: 'utf8' })
      .split('\0').filter((f) => /\.(test|spec)\.[cm]?[jt]sx?$/.test(f))
    const found = files.flatMap((f) => {
      const src = readFileSync(path.join(ROOT, f), 'utf8')
      const lists = src.includes('afterAll(') && src.includes('.splice(0)') ? heldPastTheTest(src) : []
      const parked = src.includes('new Promise') ? parkedPastTheTest(src) : []
      return [...lists, ...parked].map((l) => `${f}: ${l}`)
    })
    expect(found, 'let held work go in an afterEach: tests/setup/kept-work-end.ts waits out kept work after each test').toEqual([])
  })
})
