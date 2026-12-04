/**
 * The replica browser fixture's sleep answers once the replica judged the Mac away by its quiet
 * window (x-walnut-offline-why: away), never as soon as a read is answered from the copies: the
 * first read after the SIGSTOP is answered from them because its stream to the stopped Mac failed
 * (`suspect`, presence `unreachable`), and a spec that counted its reads from there saw every one
 * of them marked suspect, though none waited on the Mac (2026-12-04, Nightly extra tests run
 * 47364161231, replica-away-read.spec.ts "5 loads"). Every way the fixture puts the Mac to sleep
 * waits for that verdict, a new one too.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = path.resolve(import.meta.dirname, '..', '..')
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8')

describe('replica browser fixture: a sleep waits for the away verdict', () => {
  it('every sleep of the Mac is followed by a waitAway that waits for the judged verdict', () => {
    const src = read('tests/e2e/browser/replica-server.ts')
    const sleeps = src.split('\n').filter((l) => l.includes('c.sleepMac()'))
    expect(sleeps.length).toBeGreaterThan(0)
    for (const line of sleeps) expect(line, line.trim()).toMatch(/c\.waitAway\([^)]*\{ judged: true \}\)/)
    const waits = src.match(/c\.waitAway\([^)]*\)/g) ?? []
    expect(waits.filter((w) => !w.includes('{ judged: true }')), 'a waitAway that returns on a failed stream').toEqual([])
  })

  it('the judged wait reads the away verdict, not only the copies\' age', () => {
    const src = read('tests/helpers/replica-cluster.ts')
    const body = src.slice(src.indexOf('async waitAway('), src.indexOf('async waitBack('))
    expect(body).toContain("headers['x-walnut-offline-why'] === 'away'")
    expect(body).toMatch(/!opts\.judged \|\|/)
  })
})
