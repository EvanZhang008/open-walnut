/**
 * The leader-switch test knobs (WALNUT_LEADER_SWITCH_TEST_KNOBS) are turned on only by the switch
 * rehearsal's own launchers in scripts/leader-switch/, never by Walnut itself or by anything that
 * starts a real Walnut (a deploy, an install, the Mac app, CI's own environment). With them on, a
 * server takes test-only answers: where a switch job dies, a cut witness link, and a plugin the
 * person installed placed on the machine that led before (integration-loader.ts
 * rehearsalPlacesInstalled, review round 3, R4: a test knob in production code). A server that
 * never sees the knob set never takes any of them.
 *
 * Every file outside tests/ that names the knob is listed below as setting it or only reading it; a
 * new one fails here until it is listed, and only a rehearsal launcher may set it. Reads the files,
 * runs nothing.
 */
import { describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dirname, '../..')
const KNOB = 'WALNUT_LEADER_SWITCH_TEST_KNOBS'

/** The rehearsal's launchers: each sets the knob for the servers it starts on synthetic homes. */
const SETS = [
  'scripts/leader-switch/rehearsal-server.ts',
  'scripts/leader-switch/plugin-backend-rehearsal.ts',
  'scripts/leader-switch/remote-world.ts',
]

/** Walnut's own code: each reads the knob (on only when it is exactly '1'), none sets it. */
const READS = [
  'src/core/integration-loader.ts',
  'src/core/leader/switch/witness-transport.ts',
  'src/web/routes/leader-switch.ts',
]

/**
 * Walnut's own code that holds the name once, as a constant (flow.ts TEST_KNOBS_ENV), and reads it from a job's env
 * (the two switch jobs take their env as a parameter, so they read `env[TEST_KNOBS_ENV]`, never process.env directly).
 */
const READS_BY_CONSTANT = ['src/core/leader/switch/flow.ts']

/** A line that sets the knob: an assignment, an env object's field, a shell export. Never a comparison. */
const SETTING = new RegExp(`${KNOB}['"]?\\]?\\s*(?::|=(?!=)|\\?\\?=)`)

const isComment = (line: string) => /^\s*(\*|\/\/|\/\*|#)/.test(line)

function namingFiles(): string[] {
  const out = execFileSync('git', ['grep', '-l', '-I', '--untracked', '-F', KNOB], { cwd: ROOT, encoding: 'utf8' })
  // A file that names it only in comments (a doc line saying what the knob does) holds no knob.
  const code = (f: string) => fs.readFileSync(path.join(ROOT, f), 'utf8').split('\n').some((l) => !isComment(l) && l.includes(KNOB))
  return out.split('\n').filter((f) => f && !f.startsWith('tests/') && !f.includes('node_modules/') && code(f))
}

function settingLines(file: string): string[] {
  return fs.readFileSync(path.join(ROOT, file), 'utf8').split('\n').filter((l) => !isComment(l) && SETTING.test(l))
}

describe('the leader-switch test knobs are set only by the rehearsal', () => {
  const files = namingFiles()

  it('every file that names them is listed: a rehearsal launcher sets them, Walnut only reads them', () => {
    expect(files.filter((f) => !SETS.includes(f) && !READS.includes(f) && !READS_BY_CONSTANT.includes(f)), `name ${KNOB} only in a rehearsal launcher (scripts/leader-switch/) or read it in Walnut's code, and list the file here`).toEqual([])
  })

  it('no file of Walnut\'s own, and nothing that starts a real Walnut, sets them', () => {
    const setters = files.filter((f) => settingLines(f).length > 0)
    expect(setters.filter((f) => !SETS.includes(f))).toEqual([])
    expect(SETS.every((f) => f.startsWith('scripts/leader-switch/'))).toBe(true)
  })

  it('Walnut reads them as on only when exactly \'1\'', () => {
    for (const f of READS) {
      const reads = fs.readFileSync(path.join(ROOT, f), 'utf8').split('\n').filter((l) => !isComment(l) && l.includes(KNOB))
      expect(reads.length, f).toBeGreaterThan(0)
      for (const l of reads) expect(l, f).toMatch(new RegExp(`process\\.env\\.${KNOB} [!=]== '1'`))
    }
  })

  it('the constant\'s file reads it as on only when exactly \'1\', and no file of src/ sets it', () => {
    for (const f of READS_BY_CONSTANT) {
      const lines = fs.readFileSync(path.join(ROOT, f), 'utf8').split('\n').filter((l) => !isComment(l) && l.includes('[TEST_KNOBS_ENV]') && !/^export const TEST_KNOBS_ENV\b/.test(l))
      expect(lines.length, f).toBeGreaterThan(0)
      for (const l of lines) expect(l, f).toMatch(/\[TEST_KNOBS_ENV\] [!=]== '1'/)
    }
    const users = execFileSync('git', ['grep', '-l', '-I', '--untracked', '-F', 'TEST_KNOBS_ENV', '--', 'src'], { cwd: ROOT, encoding: 'utf8' }).split('\n').filter(Boolean)
    for (const f of users) {
      const sets = fs.readFileSync(path.join(ROOT, f), 'utf8').split('\n').filter((l) => !isComment(l) && /\[?TEST_KNOBS_ENV\]?\s*(:|=(?!=))/.test(l) && !/^export const TEST_KNOBS_ENV\b/.test(l))
      expect(sets, `${f} sets the test gate: only a rehearsal launcher in scripts/leader-switch/ may`).toEqual([])
    }
  })

  it('the scan sees the sites it judges', () => {
    for (const f of SETS) expect(settingLines(f).length, f).toBeGreaterThan(0)
    expect(SETTING.test(`process.env.${KNOB} === '1'`)).toBe(false)
    expect(SETTING.test(`process.env.${KNOB} = '1'`)).toBe(true)
    expect(SETTING.test(`{ ${KNOB}: '1' }`)).toBe(true)
    expect(SETTING.test(`export ${KNOB}=1`)).toBe(true)
  })
})
