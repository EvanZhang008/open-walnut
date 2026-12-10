/**
 * Calls a test starts at once share one clock. A Promise.all whose calls pass different `now`
 * values races them: whichever call reaches a time-keyed cache first stamps it, so what a later
 * call finds depends on I/O order (tests/core/leader/switch/switch-plan-read.test.ts failed in
 * main CI on 2026-12-10 that way). Steps in time go one after another, each awaited.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.join(import.meta.dirname, '..', '..')
const SELF = 'tests/core/concurrent-calls-one-clock-guard.test.ts'

function testFiles(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = `${dir}/${e.name}`
    if (e.isDirectory()) { if (e.name !== 'node_modules' && e.name !== 'fixtures') testFiles(rel, out) }
    else if (/\.test\.tsx?$/.test(e.name) && rel !== SELF) out.push(rel)
  }
  return out
}

/** The body of each Promise.all([...]) in `src`, by bracket count. */
export function promiseAllBodies(src: string): { at: number; body: string }[] {
  const found: { at: number; body: string }[] = []
  const re = /Promise\.all\(\s*\[/g
  for (let m = re.exec(src); m; m = re.exec(src)) {
    let depth = 1
    let i = m.index + m[0].length
    for (; i < src.length && depth > 0; i++) {
      if (src[i] === '[') depth++
      else if (src[i] === ']') depth--
    }
    found.push({ at: src.slice(0, m.index).split('\n').length, body: src.slice(m.index + m[0].length, i - 1) })
  }
  return found
}

/** The distinct `now:` values passed inside one Promise.all. */
export function clocksIn(body: string): string[] {
  return [...new Set([...body.matchAll(/\bnow:\s*([^,}\n]+)/g)].map((m) => m[1]!.trim()))]
}

describe('calls a test starts at once share one clock', () => {
  it('reads every now: value inside one Promise.all', () => {
    const src = 'await Promise.all([f({ now: A }), f({ now: A }),\n  g({ now: A + 10 })])'
    expect(promiseAllBodies(src)).toHaveLength(1)
    expect(clocksIn(promiseAllBodies(src)[0]!.body)).toEqual(['A', 'A + 10'])
    expect(clocksIn('f({ now: A }), f({ now: A })')).toEqual(['A'])
  })

  it('no Promise.all in a test passes two different now values', () => {
    const bad: string[] = []
    for (const f of testFiles('tests')) {
      const src = fs.readFileSync(path.join(ROOT, f), 'utf8')
      for (const { at, body } of promiseAllBodies(src)) {
        const clocks = clocksIn(body)
        if (clocks.length > 1) bad.push(`${f}:${at}: ${clocks.join(' | ')}`)
      }
    }
    expect(bad, 'calls started at once race on a time-keyed cache: give them one now, and await each later step on its own').toEqual([])
  })
})
