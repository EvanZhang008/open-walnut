/**
 * Every quiet hold Walnut or a plugin sets is either one the person started (it holds the phone's
 * pushes for as long as it lasts) or one that follows a state outside Walnut, which says when that
 * state began (`outsideSince`), so it holds pushes at most 12 hours from then (push/open-hold.ts).
 *
 * Without that limit, a plugin that mirrors an outside state nobody switches off (such as a system
 * Do Not Disturb) would hold every push for as long as the state stays on. A new place that sets a
 * hold fails here until it is listed with which kind it is.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(__dirname, '../../..')

/** file -> why its holds are the person's own, or 'outside' (each call names outsideSince). */
const SETTERS: Record<string, string> = {
  'src/web/routes/quiet.ts': 'person: the Quiet toggle in Walnut',
  'src/core/focus-spaces/active.ts': 'person: entering a focus space',
  'src/core/plugins/plugin-notifications.ts': 'person: the plugin host passes on what each plugin says (outsideSince included)',
  'plugin-store/walnut-rhythm/src/server/runtime.ts': 'outside',
}

function files(dir: string): string[] {
  const abs = path.join(ROOT, dir)
  if (!fs.existsSync(abs)) return []
  return fs.readdirSync(abs, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile() && /\.(ts|tsx|mjs|js)$/.test(e.name) && !/\.test\./.test(e.name))
    .map((e) => path.relative(ROOT, path.join(e.parentPath, e.name)))
    .filter((f) => !f.includes('node_modules') && !f.includes('/dist/') && !f.includes('/tests/'))
}

describe('quiet hold setters', () => {
  const found = new Map<string, string[]>()
  for (const file of [...files('src'), ...files('plugin-store'), ...files('examples/plugins')]) {
    if (file === 'src/core/quiet/quiet-state.ts') continue
    const text = fs.readFileSync(path.join(ROOT, file), 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '')
    const calls = [...text.matchAll(/\b(?:setQuiet|notifications\.quiet\.set|quiet\.set)\(\{[^\n]*|\bsetQuiet\(\{\s*$/gm)].map((m) => m[0])
    if (calls.length) found.set(file, calls)
  }

  it('finds the holds it guards', () => {
    expect([...found.keys()].sort()).toEqual(expect.arrayContaining(Object.keys(SETTERS)))
  })

  it('every place that sets a hold is listed with its kind', () => {
    expect([...found.keys()].filter((f) => !SETTERS[f]), 'a new quiet hold: list it in SETTERS; one that follows a state outside Walnut passes outsideSince').toEqual([])
  })

  it('a hold that follows a state outside Walnut says when it began', () => {
    for (const [file, kind] of Object.entries(SETTERS)) {
      if (kind !== 'outside') continue
      for (const call of found.get(file) ?? []) expect(call, file).toContain('outsideSince')
    }
  })
})
