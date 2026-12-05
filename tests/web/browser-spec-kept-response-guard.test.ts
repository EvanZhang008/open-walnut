/**
 * A browser spec never keeps a Playwright Response to read its body later. Chromium holds a
 * response's body only while its shared buffer has room, so a body read minutes after the answer
 * came is gone: "Network.getResponseBody: No resource with given identifier found" (2026-12-05,
 * Nightly extra tests run 47539087542, replica-away-read.spec.ts reading the boot's /api/config
 * when Settings opened). A spec that keeps answers keeps their bodies, read as they come
 * (replica-away-read.spec.ts `keptRead`). This finds every collection typed to hold Responses.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = path.resolve(import.meta.dirname, '..', '..')
const DIR = path.join(ROOT, 'tests/e2e/browser')
const KEPT = /\b(Map|Record)<[^<>]*,\s*Response\b[^<>]*>|\bSet<Response\b|(?<![\w.])Response\[\]|\bArray<Response\b/

function files(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) return e.name === 'node_modules' ? [] : files(p)
    return /\.ts$/.test(e.name) ? [p] : []
  })
}

describe('browser specs read a body as it comes', () => {
  it('no spec keeps Responses in a collection for a later body read', () => {
    const offenders = files(DIR).flatMap((f) => fs.readFileSync(f, 'utf8').split('\n')
      .map((line, i) => ({ line, at: `${path.relative(ROOT, f)}:${i + 1}` }))
      .filter(({ line }) => KEPT.test(line) && !/^\s*(\/\/|\*)/.test(line))
      .map(({ at, line }) => `${at}: ${line.trim()}`))
    expect(offenders).toEqual([])
  })

  it('catches the shape that failed', () => {
    expect(KEPT.test('  const reads = new Map<string, Response>()')).toBe(true)
    expect(KEPT.test('  const byPath: Record<string, Response | undefined> = {}')).toBe(true)
    expect(KEPT.test('  const seen: Response[] = []')).toBe(true)
    expect(KEPT.test('  const reads = new Map<string, KeptRead>()')).toBe(false)
    expect(KEPT.test('  const answers: APIResponse[] = []')).toBe(false)
    expect(KEPT.test('  const r: Promise<Response> = page.waitForResponse(match)')).toBe(false)
  })
})
