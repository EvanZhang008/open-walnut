/**
 * A `vi.waitFor` whose callback awaits an HTTP request names its own timeout.
 *
 * `vi.waitFor` gives up after 1 s by default, and it counts the callback's own time: one request
 * slower than that loses the wait however right its answer is. A route's first read loads the
 * layers it needs, which on a busy machine takes seconds (2026-12-11: the leader hosts read gives
 * its plan part 3 s, the first load of the plugin and session layers took 9 s, so each read took
 * 3 s and a wait with no timeout failed on a clean main while every answer was right). A wait on
 * a request therefore says how long it may take.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

const ROOT = join(__dirname, '../..')

function testFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules') continue
    const p = join(dir, name)
    if (statSync(p).isDirectory()) testFiles(p, out)
    else if (/\.test\.tsx?$/.test(name)) out.push(p)
  }
  return out
}

/** The text of every `vi.waitFor(...)` call of a source, with the line it starts on. */
export function waitForCalls(src: string): Array<{ line: number; call: string }> {
  const out: Array<{ line: number; call: string }> = []
  for (const m of src.matchAll(/vi\.waitFor\(/g)) {
    const start = m.index + m[0].length
    let depth = 1
    let j = start
    while (j < src.length && depth > 0) {
      const c = src[j]
      if (c === '(' || c === '[' || c === '{') depth++
      else if (c === ')' || c === ']' || c === '}') depth--
      j++
    }
    out.push({ line: src.slice(0, m.index).split('\n').length, call: src.slice(start, j - 1) })
  }
  return out
}

const asksOverHttp = (call: string) => /\brequest\(|\bfetch\(/.test(call)
const namesTimeout = (call: string) => /\btimeout\b/.test(call)

describe('guard: a vi.waitFor that awaits a request names its timeout', () => {
  it('the scan reads a call as written', () => {
    const src = [
      'await vi.waitFor(async () => expect((await request(app()).get("/x")).body).toEqual({ a: 1 }))',
      'await vi.waitFor(async () => { expect((await fetch(url)).status).toBe(200) }, { timeout: 15_000 })',
      'await vi.waitFor(() => expect(calls).toHaveLength(1))',
    ].join('\n')
    const calls = waitForCalls(src)
    expect(calls.map((c) => c.line)).toEqual([1, 2, 3])
    expect(calls.map((c) => [asksOverHttp(c.call), namesTimeout(c.call)])).toEqual([[true, false], [true, true], [false, false]])
  })

  it('no test waits on a request with the default 1 s', () => {
    const bare: string[] = []
    let seen = 0
    for (const file of testFiles(join(ROOT, 'tests'))) {
      if (file === __filename) continue
      for (const c of waitForCalls(readFileSync(file, 'utf8'))) {
        if (!asksOverHttp(c.call)) continue
        seen++
        if (!namesTimeout(c.call)) bare.push(`${relative(ROOT, file)}:${c.line}`)
      }
    }
    // The scan still finds them (a renamed helper would read as "none").
    expect(seen).toBeGreaterThan(10)
    expect(bare, 'give each a timeout: vi.waitFor(async () => ..., { timeout: 15_000 })').toEqual([])
  })
})
