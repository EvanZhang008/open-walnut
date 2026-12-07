/**
 * A new UI test starts without the marks an earlier test left in the app's preferences.
 *
 * UI tests share one simulator and the same fixture ids, and the preferences outlive a launch. CI
 * run 47677519449: PreviewDockPlacementUITests opened the VP's Brief, and ThreadInstantUITests'
 * Brief, written at the same fixture time, wore no dot (`walnut.org.briefSeen`). A new test's first
 * launch (`LocalDataReset.eraseCachesForNewUITest`) removes `perTestPreferenceKeys`.
 *
 * The class: every owner a Disconnect erases by name (`LocalDataReset.erase`, step 1) that writes
 * its state into the preferences is either in `perTestPreferenceKeys` or KEPT here with the reason.
 * A new such owner fails this test until it is one or the other.
 */
import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

const WALNUT = join(__dirname, '..', '..', 'ios-native', 'Walnut')
const RESET = readFileSync(join(WALNUT, 'Core', 'LocalDataReset.swift'), 'utf8')

/** Owners that keep preferences across a new test on purpose, and why (shrink only). */
const KEPT: Record<string, string> = {
  ComposerDrafts: 'UITestLaunch empties the drafts itself on every launch (freshDraftArguments)',
}

function swiftFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) swiftFiles(path, out)
    else if (name.endsWith('.swift')) out.push(path)
  }
  return out
}
const SOURCES = swiftFiles(WALNUT).map(p => readFileSync(p, 'utf8'))

/** The body of the type declared as `name`, from its declaration to the next top-level type. */
function typeBody(name: string): string | undefined {
  const decl = new RegExp(`^(?:@\\w+\\s+)*(?:public |private |fileprivate )?(?:final )?(?:class|struct|enum|actor) ${name}\\b`, 'm')
  for (const src of SOURCES) {
    const m = decl.exec(src)
    if (!m) continue
    const rest = src.slice(m.index)
    const next = rest.slice(1).search(/^(?:@\w+\s+)*(?:public |private |fileprivate )?(?:final )?(?:class|struct|enum|actor|extension) \w+/m)
    return next < 0 ? rest : rest.slice(0, next + 1)
  }
  return undefined
}

/** The owners `erase` clears by name in its step 1. */
function erasedOwners(): string[] {
  const start = RESET.indexOf('// 1. In-memory state')
  const end = RESET.indexOf('// 2.', start)
  expect(start, 'LocalDataReset.erase names its in-memory owners').toBeGreaterThan(-1)
  return [...new Set([...RESET.slice(start, end).matchAll(/^\s*([A-Z]\w+)\.(?:shared\.)?\w+\(/gm)].map(m => m[1]))]
}

/** The keys `perTestPreferenceKeys` lists, as written. */
function perTestKeys(): string {
  const m = RESET.match(/static var perTestPreferenceKeys: \[String\] \{([\s\S]*?)\n {4}\}/)
  expect(m, 'LocalDataReset.perTestPreferenceKeys').toBeTruthy()
  return m![1]
}

describe("a new UI test starts without an earlier test's preference marks", () => {
  it("a new test's first launch removes the per-test keys", () => {
    const body = RESET.slice(RESET.indexOf('static func eraseCachesForNewUITest'))
    expect(body.slice(0, body.indexOf('return removed'))).toMatch(/for key in perTestPreferenceKeys \{ prefs\.removeObject\(forKey: key\) \}/)
  })

  it('every erased owner that writes the preferences is reset per test or kept with a reason', () => {
    const owners = erasedOwners()
    expect(owners).toContain('OrgBriefSeen')
    const keys = perTestKeys()
    const missing = owners.filter(o => {
      const body = typeBody(o)
      return body !== undefined && /defaults\??\.set\(/.test(body) && !keys.includes(`${o}.`) && !KEPT[o]
    })
    expect(missing, 'add its key to perTestPreferenceKeys, or to KEPT with why a new test keeps it').toEqual([])
    for (const kept of Object.keys(KEPT)) expect(owners, `KEPT names ${kept}, which erase no longer clears`).toContain(kept)
  })
})
