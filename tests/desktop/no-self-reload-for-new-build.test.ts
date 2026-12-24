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
 * loaded again, and a page that holds too much memory gets a new process, which loads the page
 * again. Not covered here: the Mac app on WebKit loads the console again when a server it owns
 * restarts (desktop/main.swift loadWebUI).
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { PAGE_RULES, PageJudge } from '../../desktop/electron/src/page-rules.js'

const ROOT = path.resolve(__dirname, '../..')
const read = (file: string): string => fs.readFileSync(path.join(ROOT, file), 'utf8')
/** The code alone: a comment may name what is gone. */
const code = (file: string): string => read(file).replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
const count = (source: string, what: RegExp): number => source.match(what)?.length ?? 0
/** A member of a Swift type or a TypeScript class, from its head to its closing brace. */
const bodyOf = (source: string, head: string): string => {
  const from = source.indexOf(head)
  expect(from, `${head} not found`).toBeGreaterThanOrEqual(0)
  return source.slice(from, source.indexOf('\n    }\n', from))
}
/** The web app's code, read once: every file but the module the rule lives in. */
let web: Array<[string, string]> | null = null
const webCode = (): Array<[string, string]> => web ??= (fs.readdirSync(path.join(ROOT, 'web/src'), { recursive: true }) as string[])
  .map((f) => f.split(path.sep).join('/'))
  .filter((f) => /\.tsx?$/.test(f) && f !== 'utils/stale-assets.ts')
  .map((f) => [f, code(`web/src/${f}`)])
const webFilesWith = (word: string): string[] => webCode().filter(([, source]) => source.includes(word)).map(([f]) => f).sort()

describe('a newer build alone never loads an open page again', () => {
  it('the web page: a hidden tab keeps its build, and the one reload for a newer build is the press on the notice', () => {
    const source = read('web/src/utils/stale-assets.ts')
    expect(source).toMatch(/^const RELOAD_HIDDEN_TAB = false;$/m)
    expect(source).toContain('reloadWhenHidden: deps?.reloadWhenHidden ?? RELOAD_HIDDEN_TAB')
    // Nobody turns the reload back on from outside, and nobody but the notice asks for it.
    expect(webFilesWith('reloadWhenHidden')).toEqual([])
    expect(webFilesWith('initStaleBuildUpgrade')).toEqual(['main.tsx'])
    expect(code('web/src/main.tsx')).toMatch(/initStaleBuildUpgrade\(\s*\)/)
    expect(webFilesWith('reloadForUpgrade')).toEqual(['components/common/StaleBuildPill.tsx'])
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
    // Memory is the only reason there is, and the judge reads `stale` nowhere: it is the sample's field alone.
    const rules = code('desktop/electron/src/page-rules.ts')
    const reasons = /export type Reason = (.*)/.exec(rules)?.[1].split('|').map((r) => r.trim()).sort()
    expect(reasons).toEqual([`'footprint'`, `'footprint_forced'`])
    expect(count(rules, /\bstale\b/g)).toBe(1)
    // What acts on the judge restarts a page in one place, never reloads one, and uses `stale` for the log alone.
    const care = code('desktop/electron/src/page-care.ts')
    expect(care).not.toMatch(/stale_bundle|new_build/)
    expect(care).not.toMatch(/\.(reload|reloadIgnoringCache|loadURL)\(/)
    expect(count(care, /host\.restart\(/g)).toBe(1)
    const stale = care.split('\n').filter((line) => /\bstale\b/.test(line))
    expect(stale).toHaveLength(2)
    for (const line of stale) expect(line, 'a use of `stale` that is not the sample or the log').toMatch(/stale: !!this\.bundle|servedBundle/)
  })

  it('the Mac app on WebKit: no way from a newer bundle to a recycle, and no reload but after a crash', () => {
    const policy = code('desktop/WebContentPolicy.swift')
    expect(policy).not.toMatch(/staleBundle|idleForStaleBundle/)
    expect(bodyOf(policy, 'func verdict(for sample: WebContentSample')).not.toContain('bundleStale')
    const reasons = /enum RecycleReason: String \{([\s\S]*?)\n\}/.exec(policy)?.[1].match(/case (\w+)/g)?.sort()
    expect(reasons).toEqual(['case footprint', 'case footprintForced'])
    const watchdog = code('desktop/WebContentWatchdog.swift')
    // The one reload is the page's after its process ended.
    expect(watchdog).not.toContain('reloadFromOrigin')
    expect(count(watchdog, /\.reload\(\)/g)).toBe(1)
    expect(bodyOf(watchdog, 'func pageProcessDidTerminate()')).toMatch(/\.reload\(\)/)
    // A recycle starts from the policy's verdict or the press on the memory notice (its function and
    // three calls), and the newer bundle is read twice: into the sample, and into the log. One more
    // of either must be shown to load no page for a newer bundle before these numbers move.
    expect(count(watchdog, /startRecycle\(/g)).toBe(4)
    expect(count(watchdog, /bundleStale/g)).toBe(2)
  })
})
