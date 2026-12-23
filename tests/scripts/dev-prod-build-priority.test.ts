/**
 * A deploy's build runs below the production server it shares the Mac with
 * (scripts/lib/build-priority.sh, walnut_build_low): every build child of the full deploy
 * (scripts/dev-prod.sh) and of the web-only one (scripts/deploy-web.sh) runs through
 * "${BUILD_LOW[@]}", which on macOS is the utility QoS clamp plus nice.
 *
 * Why: nice alone does not lower a macOS process's scheduling priority (measured 2026-12-04: a shell
 * under nice 10 started by hand still ran at priority 31, the production server's own Interactive
 * band; under taskpolicy -c utility, 20). A queued deploy is already in launchd's utility band; the
 * clamp keeps a deploy started by hand there too (scripts/lib/build-priority.sh).
 * A build step (a type check, vite, the compiled files, a bun build script) started with a bare
 * `nice -n` or with nothing fails here.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'

const ROOT = path.join(import.meta.dirname, '..', '..')
const LIB = path.join(ROOT, 'scripts', 'lib', 'build-priority.sh')
const SCRIPTS = ['scripts/dev-prod.sh', 'scripts/deploy-web.sh']
const code = SCRIPTS.flatMap((file) => fs.readFileSync(path.join(ROOT, file), 'utf-8').split('\n')
  .map((text, i) => ({ file, text, line: i + 1 })).filter((l) => !/^\s*#/.test(l.text)))
const where = (l: { file: string; line: number; text: string }) => `${l.file}:${l.line}: ${l.text.trim()}`

/** A line that starts a build: a type check, vite, the compiled files, a bun build script. */
const BUILDS = /"\$WEB_TSC" --noEmit|\bwalnut_web_typecheck |"\$VITE" build|run web:build|scripts\/build-[a-z-]+\.(?:mjs|sh)"?(?:\s|$)|\bbun(?:x)? (?:x )?(?:vite|tsc)\b/

describe('a deploy build runs below the production server', () => {
  it('walnut_build_low sets the clamp on macOS and nice elsewhere, and refuses a clamp it does not know', () => {
    const words = (qos?: string) => execFileSync('/bin/bash', ['-c', `. "${LIB}"; walnut_build_low 10 || exit 1; printf '%s\\n' "\${BUILD_LOW[@]}"`], {
      env: { ...process.env, ...(qos ? { WALNUT_BUILD_QOS: qos } : {}) }, encoding: 'utf-8',
    }).trim().split('\n')
    const mac = process.platform === 'darwin' && fs.existsSync('/usr/sbin/taskpolicy')
    expect(words()).toEqual(mac ? ['/usr/sbin/taskpolicy', '-c', 'utility', 'nice', '-n', '10'] : ['nice', '-n', '10'])
    expect(words('none')).toEqual(['nice', '-n', '10'])
    expect(() => words('fast')).toThrow()
  })

  it('both deploy scripts source it before their first build', () => {
    for (const file of SCRIPTS) {
      const lines = code.filter((l) => l.file === file)
      const set = lines.findIndex((l) => /^\s*walnut_build_low "\$BUILD_NICE"/.test(l.text))
      const first = lines.findIndex((l) => BUILDS.test(l.text))
      expect(set, `${file} calls walnut_build_low`).toBeGreaterThanOrEqual(0)
      expect(first, `${file} builds something (the class is not empty)`).toBeGreaterThan(set)
    }
  })

  it('every build child runs through BUILD_LOW', () => {
    const builds = code.filter((l) => BUILDS.test(l.text))
    expect(builds.length).toBeGreaterThanOrEqual(5)
    expect(builds.filter((l) => !l.text.includes('"${BUILD_LOW[@]}"')).map(where)).toEqual([])
  })

  it('no line lowers a child with a bare nice', () => {
    expect(code.filter((l) => /\bnice -n\b/.test(l.text)).map(where)).toEqual([])
  })
})
