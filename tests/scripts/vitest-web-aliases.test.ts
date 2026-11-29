/**
 * The class: web code imports shared modules through '@open-walnut/*' aliases (web/vite.config.ts),
 * which are aliases only, never packages. A vitest config that lets tests reach web/src (its '@'
 * alias) but lacks one of them kills every file that imports it at collection, with zero
 * assertions (2026-11-29: '@open-walnut/leader-words' was missing from the notes round-trip
 * config and six files died). Every such config, as it is built (merged configs included), must
 * carry every alias the web app has.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dirname, '../..')
const webAliases = [...fs.readFileSync(path.join(ROOT, 'web/vite.config.ts'), 'utf8').matchAll(/'(@open-walnut\/[a-z0-9-]+)'\s*:/g)].map((m) => m[1]!)
const configs = fs.readdirSync(ROOT).filter((f) => /^vitest(\.[a-z0-9-]+)?\.config\.ts$/.test(f)).sort()

const aliasKeys = (alias: unknown): string[] => Array.isArray(alias)
  ? alias.map((a) => String((a as { find?: unknown }).find))
  : Object.keys((alias ?? {}) as Record<string, unknown>)

describe('every vitest config that reaches web/src has the web app\'s shared-module aliases', () => {
  it('the web app names some', () => {
    expect(webAliases.length).toBeGreaterThan(10)
    expect(webAliases).toContain('@open-walnut/leader-words')
  })

  it.each(configs)('%s', async (file) => {
    const config = (await import(path.join(ROOT, file))).default as { resolve?: { alias?: unknown } }
    const keys = aliasKeys(config.resolve?.alias)
    if (!keys.includes('@')) return
    expect(webAliases.filter((a) => !keys.includes(a))).toEqual([])
  }, 30_000)
})
