/**
 * The deploy's build runs below the production server it shares the Mac with (scripts/dev-prod.sh,
 * BUILD_LOW): every build child (web/'s type check, the web build, the compiled files) runs through
 * "${BUILD_LOW[@]}", which on macOS is the utility QoS clamp plus nice.
 *
 * Why: nice alone does not lower a macOS process's scheduling priority (measured 2026-12-04: a shell
 * under nice 10 still ran at priority 31, the production server's own Interactive band), so a deploy's
 * build took the CPU from the server and its routes timed out (36 of 40 awake hub_timeouts from 12-01
 * to 12-04 fell inside a build). Under taskpolicy -c utility the same shell ran at priority 20.
 * A new build step started with a bare `nice -n` or with nothing fails here.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const SCRIPT = path.join(import.meta.dirname, '..', '..', 'scripts', 'dev-prod.sh')
const script = fs.readFileSync(SCRIPT, 'utf-8')
const code = script.split('\n').map((text, i) => ({ text, line: i + 1 })).filter((l) => !/^\s*#/.test(l.text))

describe('the deploy build runs below the production server', () => {
  it('builds BUILD_LOW from the QoS clamp on macOS and nice elsewhere', () => {
    expect(script).toMatch(/BUILD_QOS="\$\{WALNUT_BUILD_QOS:-utility\}"/)
    expect(script).toMatch(/BUILD_LOW=\(nice -n "\$BUILD_NICE"\)/)
    expect(script).toMatch(/BUILD_LOW=\(\/usr\/sbin\/taskpolicy -c "\$BUILD_QOS" nice -n "\$BUILD_NICE"\)/)
  })

  it('every build child runs through BUILD_LOW (the class is not empty)', () => {
    const builds = code.filter((l) => /scripts\/build-binary\.mjs|run web:build|"\$WEB_TSC"/.test(l.text))
    expect(builds.length).toBeGreaterThanOrEqual(3)
    const bare = builds.filter((l) => !l.text.includes('"${BUILD_LOW[@]}"')).map((l) => `dev-prod.sh:${l.line}: ${l.text.trim()}`)
    expect(bare).toEqual([])
  })

  it('no other line lowers a child with a bare nice', () => {
    const nice = code.filter((l) => /\bnice -n\b/.test(l.text) && !/^\s*BUILD_LOW=\(/.test(l.text))
    expect(nice.map((l) => `dev-prod.sh:${l.line}: ${l.text.trim()}`)).toEqual([])
  })
})
