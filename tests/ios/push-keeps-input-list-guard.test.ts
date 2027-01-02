/**
 * A push closes every sheet on the phone, so each Swift file that takes input is listed in the iOS
 * guard with how it keeps that input (ios-native/WalnutTests/PresentationLoweringGuardTests.swift,
 * `inputKeeping`). That guard runs only where the iOS app is built, hours after a change is on main:
 * a file nobody listed was found by the next iOS run (2027-01-01). This reads the same list and the
 * same pattern out of it, so a missing or a stale row shows before a change lands.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const IOS = path.resolve(__dirname, '../../ios-native')
const guard = fs.readFileSync(path.join(IOS, 'WalnutTests/PresentationLoweringGuardTests.swift'), 'utf8')

/** The pattern of an input control, as the Swift guard writes it. */
const control = new RegExp(/inputControl = try! NSRegularExpression\(\s*pattern: #"(.+)"#\)/.exec(guard)?.[1] ?? '$.', 'm')
const table = /inputKeeping: \[String: \(keeps: Keeps, why: String\)\] = \[\n([\s\S]*?)\n {4}\]/.exec(guard)?.[1] ?? ''
const listed = [...table.matchAll(/^ {8}"([^"]+\.swift)":/gm)].map((m) => m[1]!)

/** A source without its comments, as the Swift guard reads it. */
const code = (file: string): string => fs.readFileSync(path.join(IOS, file), 'utf8').split('\n')
  .map((line) => (/^\s*(?:\/\/|\*)/.test(line) ? '' : line.split(' // ')[0]!)).join('\n')

describe('what is typed on a page a push closes is kept', () => {
  it('the list and the pattern are read from the Swift guard', () => {
    expect(listed.length).toBeGreaterThan(30)
    expect(control.test('                TextField("Name", text: $name)')).toBe(true)
    expect(control.test('                Text("Name")')).toBe(false)
  })

  it('every app file that takes input is listed there, and none that takes none', () => {
    const files = fs.readdirSync(path.join(IOS, 'Walnut'), { recursive: true, encoding: 'utf8' })
      .filter((f) => f.endsWith('.swift')).map((f) => `Walnut/${f.split(path.sep).join('/')}`)
    expect(files.length).toBeGreaterThan(50)
    const takes = files.filter((f) => control.test(code(f)))
    expect(takes.sort(), 'list it in inputKeeping with how it keeps the input, or take its row off').toEqual([...listed].sort())
  })
})
