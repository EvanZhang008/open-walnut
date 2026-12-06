/**
 * /api/config's and /api/health's build.webCommit names the web app this server serves, also after a deploy that
 * swapped only the web app under it (src/web/web-swap-marker.ts). 2026-12-02: build.commit said
 * 627ee6654 while production served the web app of 69f296b82c, and a task judged production by it.
 *
 * Guards: the marker the swap writes is the one the server reads; the swap cannot run without the
 * web app's commit; every script that swaps a web app goes through scripts/web-swap.mjs.
 */
import { describe, it, expect, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { WEB_SWAP_MARKER, buildWithWebCommit, swappedWebCommit } from '../../src/web/web-swap-marker.js'

const REPO = path.resolve(__dirname, '../..')
const read = (rel: string) => fs.readFileSync(path.join(REPO, rel), 'utf8')
const dirs: string[] = []
afterEach(() => { for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }) })
const tmp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'web-swap-marker-')); dirs.push(d); return d }

describe('swappedWebCommit', () => {
  it('reads the commit a swap left, and nothing else', async () => {
    const d = tmp()
    expect(await swappedWebCommit(d)).toBeNull()
    expect(await swappedWebCommit(null)).toBeNull()
    fs.writeFileSync(path.join(d, WEB_SWAP_MARKER), '69f296b82c61\n')
    expect(await swappedWebCommit(d)).toBe('69f296b82c61')
    fs.writeFileSync(path.join(d, WEB_SWAP_MARKER), 'not a commit\n')
    expect(await swappedWebCommit(d)).toBeNull()
  })
})

describe('buildWithWebCommit', () => {
  it('names the swapped web app, else the build commit', async () => {
    const d = tmp()
    const b = { version: '1.0.0', commit: '627ee6654', branch: 'main', builtAt: null, dirty: false }
    expect(await buildWithWebCommit(b, d)).toEqual({ ...b, webCommit: '627ee6654' })
    fs.writeFileSync(path.join(d, WEB_SWAP_MARKER), '69f296b82c61\n')
    expect(await buildWithWebCommit(b, d)).toEqual({ ...b, webCommit: '69f296b82c61' })
    expect(await buildWithWebCommit({ ...b, commit: null }, null)).toEqual({ ...b, commit: null, webCommit: null })
  })
})

describe('the swap and the server agree', () => {
  it('scripts/web-swap.mjs writes the marker the server reads, and requires --web-commit', () => {
    const swap = read('scripts/web-swap.mjs')
    expect(swap.match(/export const MARKER = '([^']+)'/)?.[1]).toBe(WEB_SWAP_MARKER)
    expect(swap).toMatch(/--web-commit <sha of the web app> is required/)
    expect(swap).toMatch(/writeAtomic\(path\.join\(now\.staticDir, MARKER\)/)
  })

  it('every route that reports a build names the web app served too (buildWithWebCommit)', () => {
    // 2026-12-06: /api/config had build.webCommit and /api/health did not; a lead read /api/health.
    const dir = path.join(REPO, 'src/web/routes')
    const reporters = fs.readdirSync(dir).filter((f) => f.endsWith('.ts') && /\bbuild(: |\s*=\s*)[^\n]*getBuildInfo\(\)|const buildInfo = getBuildInfo\(\)/.test(read(`src/web/routes/${f}`)))
    expect(reporters.sort()).toEqual(['config.ts', 'system.ts'])
    for (const f of reporters) {
      const src = read(`src/web/routes/${f}`)
      expect(src, f).toMatch(/buildWithWebCommit\((getBuildInfo\(\)|buildInfo), \w+\?\.staticDir\)/)
      expect(src, f).not.toMatch(/build: getBuildInfo\(\)/)
    }
  })

  it('every script that swaps a web app under a running server goes through web-swap.mjs', () => {
    const scripts = fs.readdirSync(path.join(REPO, 'scripts')).filter((f) => /\.(sh|mjs|ts)$/.test(f))
    const swappers = scripts.filter((f) => /web-swap\.mjs/.test(read(`scripts/${f}`)) && f !== 'web-swap.mjs')
    expect(swappers).toEqual(['deploy-web.sh'])
    expect(read('scripts/deploy-web.sh')).toMatch(/--web-commit "\$WEB_COMMIT"/)
  })
})
