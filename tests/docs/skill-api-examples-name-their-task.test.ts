/**
 * Every curl example in a skill Walnut ships that calls Walnut's own API says the task it runs for.
 *
 * Why (2026-12-27): agents copy these lines into their scripts, and about 28,000 requests in a day were
 * logged with no name, so nobody could say whose they were. The header is a label for the request log
 * (src/lib/caller-name.ts scriptTaskOf), read by no gate; outside a session it is empty and curl drops it.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { CALLER_TASK_HEADER } from '../../src/lib/caller-name.js'

const SKILLS = path.join(__dirname, '../../src/data/skills')

const calls = (fs.readdirSync(SKILLS, { recursive: true }) as string[])
  .filter((f) => f.endsWith('.md'))
  .flatMap((f) => fs.readFileSync(path.join(SKILLS, f), 'utf8').split('\n').map((text, i) => ({ at: `${f}:${i + 1}`, text })))
  .filter(({ text }) => /\bcurl -/.test(text) && /WALNUT_SERVER_URL|:3456\/|"\$base/.test(text))

describe('the API examples in the shipped skills', () => {
  it('each names its task', () => {
    expect(calls.length).toBeGreaterThan(10)
    expect(calls.filter(({ text }) => !text.includes(`-H "${CALLER_TASK_HEADER}: `)).map(({ at }) => at)).toEqual([])
  })
})
