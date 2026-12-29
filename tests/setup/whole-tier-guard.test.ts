import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { wholeTierRefusal } from './whole-tier-guard'

const ROOT = path.resolve(import.meta.dirname, '../..')
const refused = (words: string[], env: Record<string, string> = {}, tty = false) => wholeTierRefusal(['bun', '/r/node_modules/vitest/vitest.mjs', ...words], env, tty) !== undefined

describe('vitest run with no test file is refused, not a run of every file', () => {
  it('refuses a config alone, an empty list, and options whose value is no file', () => {
    expect(refused(['run'])).toBe(true)
    expect(refused(['run', '--config', 'vitest.config.ts'])).toBe(true)
    expect(refused(['run', '--config=vitest.e2e.config.ts', ''])).toBe(true)
    expect(refused(['run', '--reporter', 'dot', '-t', 'reorders', '--no-coverage'])).toBe(true)
    expect(refused(['run', '--config', 'vitest.config.ts', '--outputFile.json', '/tmp/r.json', '--poolOptions.forks.maxForks', '2'])).toBe(true)
    // vitest runs once when it has no terminal, by --run, and wherever `run` stands.
    expect(refused(['--config', 'vitest.config.ts'])).toBe(true)
    expect(refused(['--run', '--root', '.'], {}, true)).toBe(true)
    expect(refused(['--root', '.', 'run'], {}, true)).toBe(true)
    // bun x and npx name themselves where a package script names its own.
    expect(refused(['run'], { npm_lifecycle_event: 'bunx' })).toBe(true)
  })
  it('lets a named file, a cut of a tier, a watch and a tier meant whole run', () => {
    expect(refused(['run', '--config', 'vitest.config.ts', 'tests/core/a.test.ts'])).toBe(false)
    expect(refused(['run', 'task-manager', '-t', 'x'])).toBe(false)
    expect(refused(['run', '--shard=1/8'])).toBe(false)
    expect(refused(['run', '--changed', 'main'])).toBe(false)
    expect(refused(['run', '--dir', 'tests/core'])).toBe(false)
    expect(refused(['--config', 'vitest.config.ts'], {}, true)).toBe(false)
    expect(refused(['tests/core/a.test.ts'])).toBe(false)
    expect(refused(['list', '--filesOnly'])).toBe(false)
    expect(wholeTierRefusal(['bun', '/r/node_modules/vitest/dist/workers/forks.js'], {})).toBeUndefined()
    expect(refused(['run'], { WALNUT_WHOLE_TIER: '1' })).toBe(false)
    expect(refused(['run'], { npm_lifecycle_event: 'test:quick' })).toBe(false)
    expect(refused(['run'], { GITHUB_ACTIONS: 'true' })).toBe(false)
  })
  it('stops a real run before it starts, and every tier config inherits it', () => {
    const { npm_lifecycle_event: _e, GITHUB_ACTIONS: _g, WALNUT_WHOLE_TIER: _w, ...env } = process.env
    const r = spawnSync('bun', ['--bun', 'vitest', 'run', '--config', 'vitest.focus.config.ts'], { cwd: ROOT, env, encoding: 'utf8', timeout: 60_000 })
    expect(r.status, r.stdout + r.stderr).toBe(2)
    expect(r.stderr).toMatch(/no test file was named/)
    expect(fs.readFileSync(path.join(ROOT, 'vitest.config.ts'), 'utf8')).toMatch(/^refuseWholeTier\(\);$/m)
    for (const t of ['unit', 'integration', 'quick', 'slow', 'e2e', 'focus']) {
      expect(fs.readFileSync(path.join(ROOT, `vitest.${t}.config.ts`), 'utf8'), t).toMatch(/from '\.\/vitest\.config(\.js)?'/)
    }
  }, 90_000)
})
