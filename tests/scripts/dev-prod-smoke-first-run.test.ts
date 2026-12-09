/**
 * The deploy's smoke server (scripts/dev-prod.sh, smoke_start) boots on a fresh data home, so it
 * must turn the first-run setup off (WALNUT_FIRST_RUN_SETUP=0, src/core/first-run.ts): the
 * first-run dialog opens over every page, and the render check's scroll probe read
 * "li.fr-host covers the transcript" and waited out its 60 s on every deploy, checking nothing.
 * Every server the deploy boots on a fresh home for a browser probe is listed here.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.join(import.meta.dirname, '..', '..')
const DEV_PROD = fs.readFileSync(path.join(ROOT, 'scripts', 'dev-prod.sh'), 'utf8')

/** The body of a shell function `name() { ... }`, up to the `}` at its own indent. */
function shellFunction(src: string, name: string): string {
  const m = new RegExp(`^( *)${name}\\(\\) \\{`, 'm').exec(src)
  expect(m, `${name}() in scripts/dev-prod.sh`).not.toBeNull()
  const start = m!.index
  const end = src.indexOf(`\n${m![1]}}\n`, start)
  expect(end).toBeGreaterThan(start)
  return src.slice(start, end)
}

describe('deploy smoke boot', () => {
  it('starts its server with the first-run setup off', () => {
    expect(shellFunction(DEV_PROD, 'smoke_start')).toMatch(/^\s*WALNUT_FIRST_RUN_SETUP=0 \\$/m)
  })

  it('turns first-run off in every server it boots on a fresh home for the browser probes', () => {
    // A server the render check (devprod-render-check.mjs) loads: started by a *_start function
    // that sets OPEN_WALNUT_HOME to the deploy's own scratch home.
    const starts = [...DEV_PROD.matchAll(/^ *([a-z_]+_start)\(\) \{/gm)].map((m) => m[1])
    const probed = starts.filter((name) => {
      const body = shellFunction(DEV_PROD, name)
      return /OPEN_WALNUT_HOME="\$SMOKE_TMP/.test(body)
    })
    expect(probed).toContain('smoke_start')
    for (const name of probed) expect(shellFunction(DEV_PROD, name), name).toContain('WALNUT_FIRST_RUN_SETUP=0')
  })
})
