/**
 * A new version of Walnut going live never loads an open page again by itself. A reload loses the
 * reader's place in a long list, and with a deploy every quarter of an hour that happened at nearly
 * every switch to another app and back. The page says a newer build is there (StaleBuildPill) and
 * the reload is the reader's press.
 *
 * Three places once held "a newer build: reload when nobody looks": the web page, the Mac app on
 * Chromium and the Mac app on WebKit. This fails when any of them does so again.
 *
 * Not counted, because the page would be broken or frozen without it: a page whose own files are
 * gone from the server reloads to recover (initStaleAssetRecovery), a page whose process ended is
 * loaded again, and a page that holds too much memory gets a new process, which then runs the
 * build the server serves.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { PAGE_RULES, PageJudge } from '../../desktop/electron/src/page-rules.js'

const ROOT = path.resolve(__dirname, '../..')
const read = (file: string): string => fs.readFileSync(path.join(ROOT, file), 'utf8')
/** The code alone: a comment may name what is gone. */
const code = (file: string): string => read(file).replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
const bodyOf = (source: string, head: string): string => {
  const from = source.indexOf(head)
  expect(from, `${head} not found`).toBeGreaterThanOrEqual(0)
  return source.slice(from, source.indexOf('\n    }\n', from))
}

describe('a newer build alone never loads an open page again', () => {
  it('the web page: a hidden tab keeps its build', () => {
    const source = read('web/src/utils/stale-assets.ts')
    expect(source).toMatch(/^const RELOAD_HIDDEN_TAB = false;$/m)
    expect(source).toContain('reloadWhenHidden: deps?.reloadWhenHidden ?? RELOAD_HIDDEN_TAB')
  })

  it('the Mac app on Chromium: under the size that gets a new process, the judge holds every page', () => {
    const HOUR = 3_600_000
    const T = 1_000 * HOUR
    const lived = new PageJudge()
    let n = 0
    for (const mb of [0, 600, PAGE_RULES.warnMB, PAGE_RULES.recycleMB - 1]) {
      for (const idleMs of [0, 60_000, PAGE_RULES.awayMs, HOUR, 24 * HOUR]) {
        for (const ageMs of [0, PAGE_RULES.minAgeMs, 24 * HOUR]) {
          for (const visible of [true, false]) {
            const sample = { mb, ageMs, idleMs, visible, stale: true }
            const label = JSON.stringify(sample)
            expect(new PageJudge().verdict(sample, T), label).toEqual({ act: 'hold' })
            // And one judge that lives through them all, a minute apart.
            lived.sampled(T + n * 60_000)
            expect(lived.verdict(sample, T + n++ * 60_000), label).toEqual({ act: 'hold' })
          }
        }
      }
    }
    // Memory is the only reason there is, and what acts on it never reloads a page in place.
    expect(/export type Reason = (.*)/.exec(code('desktop/electron/src/page-rules.ts'))?.[1].trim()).toBe(`'footprint' | 'footprint_forced'`)
    const care = code('desktop/electron/src/page-care.ts')
    expect(care).not.toMatch(/stale_bundle|new_build/)
    expect(care).not.toMatch(/\.(reload|reloadIgnoringCache|loadURL)\(/)
  })

  it('the Mac app on WebKit: no way from a newer bundle to a recycle, and no reload but after a crash', () => {
    const policy = code('desktop/WebContentPolicy.swift')
    expect(policy).not.toMatch(/staleBundle|idleForStaleBundle/)
    expect(bodyOf(policy, 'func verdict(for sample: WebContentSample')).not.toContain('bundleStale')
    expect(/enum RecycleReason: String \{([\s\S]*?)\n\}/.exec(policy)?.[1].match(/case (\w+)/g)).toEqual(['case footprint', 'case footprintForced'])
    const watchdog = code('desktop/WebContentWatchdog.swift')
    expect(watchdog).not.toContain('reloadFromOrigin')
    expect(watchdog.match(/\.reload\(\)/g)).toHaveLength(1)
    expect(bodyOf(watchdog, 'func pageProcessDidTerminate()')).toContain('webView?.reload()')
  })
})
