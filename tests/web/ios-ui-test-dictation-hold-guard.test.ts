/**
 * A UI test that acts while a take's words are still pending holds the words; it never races a
 * clock. ThreadFollowUpVoiceUITests gave its silent take an 8 s `dictationDelay` and typed in the
 * meantime, expecting the words to land after the typing; on a loaded CI runner the tap and the
 * typed phrase took about 14 s, the words came first, and the test failed on an order it never
 * meant to test (2026-12-01, CI runs 46644957113 and 46738682394, ui 1/8 and 1/9). Three siblings
 * raced the same window (a Send that waits, a cancelled wait, words that land in another card).
 *
 * The rule: `-walnut.debug.dictationDelay` in a UI test is at most one second, a pause too short
 * to act in; a test that acts while words are pending launches with `DictationHold.launchArguments`
 * and calls `DictationHold.release()` once it has acted (`DebugDictationHold` in the app waits for
 * that Darwin notification). A new longer delay fails here, and so does a hold never released.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { code, swiftFiles } from './ios-timed-hide-scan'
import { body } from './ios-swift-source'

const IOS = path.resolve(import.meta.dirname, '../../ios-native')
const read = (rel: string) => fs.readFileSync(path.join(IOS, rel), 'utf8')
const MAX_DELAY_SECONDS = 1

/** Every `-walnut.debug.dictationDelay` a source passes, with its literal seconds (null: not a literal). */
function dictationDelays(src: string): { at: number; seconds: number | null }[] {
  const out: { at: number; seconds: number | null }[] = []
  const re = /walnut\.debug\.dictationDelay"/g
  for (let m = re.exec(src); m; m = re.exec(src)) {
    const value = /^\s*,\s*"([0-9.]+)"/.exec(src.slice(m.index + m[0].length))
    out.push({ at: src.slice(0, m.index).split('\n').length, seconds: value ? Number(value[1]) : null })
  }
  return out
}

/** The bodies of every `func` in `src`, by name (the first of a name). */
function funcBodies(src: string): Map<string, string> {
  const out = new Map<string, string>()
  for (const m of src.matchAll(/func\s+(\w+)\s*\(/g)) {
    if (out.has(m[1])) continue
    const b = body(src, m[1])
    if (b !== null) out.set(m[1], b)
  }
  return out
}

const uiTests = swiftFiles(path.join(IOS, 'WalnutUITests')).map((file) => ({
  rel: path.relative(IOS, file),
  src: fs.readFileSync(file, 'utf8'),
}))

describe('iOS UI tests: pending words are held, never raced', () => {
  it('reads the delays it guards (a long delay is caught)', () => {
    const sample = '["-walnut.debug.dictationDelay", "8"] + ["-walnut.debug.dictationDelay", "1"] + ["-walnut.debug.dictationDelay", d]'
    expect(dictationDelays(sample).map((d) => d.seconds)).toEqual([8, 1, null])
  })

  it('no UI test gives a take a delay long enough to act in', () => {
    const long: string[] = []
    for (const { rel, src } of uiTests) {
      for (const d of dictationDelays(src)) {
        if (d.seconds === null || d.seconds > MAX_DELAY_SECONDS) {
          long.push(`${rel}:${d.at} dictationDelay ${d.seconds ?? '(not a literal)'}: hold the words with DictationHold.launchArguments and release them once the test has acted`)
        }
      }
    }
    expect(long).toEqual([])
  })

  it('every test that holds the words releases them', () => {
    const unreleased: string[] = []
    let holders = 0
    for (const { rel, src } of uiTests) {
      if (rel.endsWith('DictationHold.swift')) continue
      for (const [name, b] of funcBodies(code(src.replace(/DictationHold\.launchArguments/g, 'HOLD_ARGS')))) {
        if (!b.includes('HOLD_ARGS')) continue
        holders++
        if (!b.includes('DictationHold.release()')) unreleased.push(`${rel} ${name}`)
      }
    }
    expect(holders, 'no UI test holds its words any more: drop DictationHold or this guard').toBeGreaterThan(0)
    expect(unreleased).toEqual([])
  })

  it('the app holds a silent take on the name the tests release', () => {
    const app = read('Walnut/Core/SilentVoiceTake.swift')
    const helper = read('WalnutUITests/DictationHold.swift')
    const appName = /static let releaseName = "([\w.]+)"/.exec(app)?.[1]
    const testName = /static let releaseName = "([\w.]+)"/.exec(helper)?.[1]
    expect(appName, 'DebugDictationHold.releaseName is gone').toBeTruthy()
    expect(testName).toBe(appName)
    expect(helper).toContain('"-walnut.debug.dictationHold", "YES"')
    // The hold is the app's debug Simulator hook only, and is listening before the take starts.
    const hook = app.slice(app.indexOf('#if DEBUG && targetEnvironment(simulator)'))
    expect(hook).toContain('final class DebugDictationHold')
    const prepare = code(body(app, 'prepareSilentUITestTranscription') ?? '')
    const shared = prepare.indexOf('DebugDictationHold.shared')
    const override = prepare.search(/uploadOverride = \{/)
    expect(shared, 'the hold must be registered when the take is prepared').toBeGreaterThan(0)
    expect(shared).toBeLessThan(override)
    expect(prepare.slice(override)).toMatch(/await hold\.wait\(\)[\s\S]*return words/)
  })
})
