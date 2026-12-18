/**
 * The grouping specs count groups on a fixture whose first sync fills the product's cache in pages
 * AFTER the server says ready, and the labeler reports nothing pending before that sync ends (old
 * mail goes straight into its sender's group). A spec that counted a group meanwhile judged the
 * product against mail that was not there yet (2026-12-18, mail-grouping-bulk's dense Retry test:
 * the strip said 5 fewer than the spec had counted, or the group kept a mail that arrived after the
 * press). `startGroupsFixture` returns only once the cache holds every Inbox mail the fixture serves;
 * these guards keep every grouping spec on it.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const DIR = path.resolve(__dirname, '../e2e/browser')
const HELPERS = 'mail-grouping-helpers.ts'
/** The env that boots the grouping message set, written as a key of the env a fixture starts with. */
const bootsGroups = /\bPW_MAIL_GROUPS(?:_DENSE)?\b['"]?\s*:/

const sources = fs.readdirSync(DIR)
  .filter((f) => f.endsWith('.ts'))
  .map((f) => ({ file: f, text: fs.readFileSync(path.join(DIR, f), 'utf8') }))

/** The text of one top-level function of the helpers file, up to its closing brace. */
function functionBody(name: string): string {
  const text = sources.find(({ file }) => file === HELPERS)!.text
  const start = text.indexOf(`export async function ${name}(`)
  expect(start, `${HELPERS} defines ${name}`).toBeGreaterThan(-1)
  return text.slice(start, text.indexOf('\n}\n', start))
}

describe('the grouping fixture', () => {
  it('every spec boots it through startGroupsFixture', () => {
    const offenders = sources.filter(({ file }) => file !== HELPERS).flatMap(({ file, text }) => text.split('\n')
      .flatMap((line, i) => bootsGroups.test(line) ? [`${file}:${i + 1}: ${line.trim()}`] : []))
    expect(offenders).toEqual([])
    expect(sources.filter(({ text }) => text.includes('startGroupsFixture(')).length).toBeGreaterThan(10)
  })

  it('startGroupsFixture returns only after the first sync is over', () => {
    const body = functionBody('startGroupsFixture')
    const started = body.indexOf('server.start(')
    const synced = body.indexOf('await waitSynced(')
    expect(started).toBeGreaterThan(-1)
    expect(synced).toBeGreaterThan(started)
    expect(synced).toBeLessThan(body.lastIndexOf('return '))
  })

  it('waitSynced compares the cache with the fixture\'s own count of its Inbox mail', () => {
    const body = functionBody('waitSynced')
    expect(body).toContain("'inbox-count'")
    expect(body).toContain('cachedTotal === want.total')
  })

  it('catches the shape it was written for', () => {
    expect(bootsGroups.test("server.start({ PW_MAIL_GROUPS: '1' })")).toBe(true)
    expect(bootsGroups.test("    PW_MAIL_GROUPS_DENSE: '1',")).toBe(true)
    expect(bootsGroups.test("{ 'PW_MAIL_GROUPS': '1' }")).toBe(true)
    expect(bootsGroups.test("const dense = process.env.PW_MAIL_GROUPS_DENSE === '1'")).toBe(false)
    expect(bootsGroups.test(' * `PW_MAIL_GROUPS=1`: the inbox-sorting message set')).toBe(false)
    expect(bootsGroups.test(' * on the `PW_MAIL_GROUPS` fixture: only')).toBe(false)
  })
})
