/**
 * A scheduled run names the slot it stands for, in its routine's own zone with the date (2026-11-28:
 * the daily 20:00 Pacific VP reflections were delivered to sessions on a sleeping Mac; the turns ran
 * 1h44m later, one read "today" from another timestamp in its context, called the day done and
 * skipped it). Every way a scheduled run is built says it: the server's clock, the session
 * executor's plain run, and a host daemon's clock (a source guard fails a new builder that does not).
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { buildScheduledMessage, scheduledSlotLine } from '../../../src/providers/trigger-envelope-core.js'
import { buildScheduledSessionMessage } from '../../../src/core/routines/trigger-envelope.js'
import { slotWords } from '../../../src/core/cron/trigger-timing.js'

const SLOT = Date.parse('2026-11-29T04:00:00Z') // Nov 28, 8:00 PM in Los Angeles
const LA = 'America/Los_Angeles'

describe('a scheduled run names its slot', () => {
  it('in the routine\'s zone, with the date, on time or late', () => {
    expect(slotWords(SLOT, LA)).toBe('Nov 28, 2026, 8:00 PM PST')
    const onTime = buildScheduledMessage('Personal VP daily reflection', 'Write today\'s reflection.', { dueAtMs: SLOT, deliveredAtMs: SLOT + 30_000, tz: LA })
    expect(onTime).toContain('This run stands for the slot of Nov 28, 2026, 8:00 PM PST')
    expect(onTime).not.toContain('late.')
    const late = buildScheduledMessage('Personal VP daily reflection', 'Write today\'s reflection.', { dueAtMs: SLOT, deliveredAtMs: SLOT + 104 * 60_000, tz: LA })
    expect(late).toContain('Nov 28, 2026, 8:00 PM PST')
    expect(late).toContain('arrives 2h late')
    // No slot known: the prompt alone, as before.
    expect(buildScheduledMessage('x', 'Run.')).not.toContain('stands for the slot')
  })

  it('the session executor\'s plain run says it too, in the schedule\'s zone', () => {
    const job = { name: 'Operations VP daily reflection', schedule: { kind: 'cron' as const, expr: '0 20 * * *', tz: LA } }
    expect(buildScheduledSessionMessage(job, 'Write today\'s reflection.', SLOT, SLOT + 60_000)).toContain(scheduledSlotLine(SLOT, LA))
    expect(buildScheduledSessionMessage(job, 'Write today\'s reflection.')).not.toContain('stands for the slot')
  })

  it('every builder of a scheduled run in src passes its slot (source guard)', () => {
    const root = path.resolve(import.meta.dirname, '..', '..', '..')
    const calls: string[] = []
    const walk = (dir: string) => {
      for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, d.name)
        if (d.isDirectory()) walk(p)
        else if (/\.ts$/.test(d.name)) {
          const src = fs.readFileSync(p, 'utf-8')
          for (const m of src.matchAll(/\b(buildScheduledMessage|buildScheduledSessionMessage)\(/g)) {
            // The call's arguments, to its own closing parenthesis.
            let depth = 1, i = m.index! + m[0].length
            for (; i < src.length && depth; i++) depth += src[i] === '(' ? 1 : src[i] === ')' ? -1 : 0
            const args = src.slice(m.index! + m[0].length, i - 1)
            // A definition ("name: string, ...") or an import is no call.
            if (/^\s*(name|job)\s*:/.test(args) || /^\s*export\s/.test(src.slice(src.lastIndexOf('\n', m.index!) + 1, m.index!))) continue
            calls.push(`${path.relative(root, p)}: ${m[1]}(${args.replace(/\s+/g, ' ').slice(0, 160)})`)
          }
        }
      }
    }
    walk(path.join(root, 'src'))
    expect(calls.length).toBeGreaterThanOrEqual(3)
    for (const c of calls) expect(c, c).toMatch(/dueAtMs|slotMs/)
  })
})
