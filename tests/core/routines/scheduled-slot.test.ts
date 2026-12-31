/**
 * A scheduled run names the slot it stands for, in its routine's own zone with the date. A run
 * delivered to a sleeping host can start late, and without the slot it may read "today" from another
 * timestamp in its context and skip the work. Every way a scheduled run is built says it: the server's clock, the session
 * clock's lead that every executor reads, and a host daemon's clock (a source guard fails a new builder that does not).
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { buildScheduledMessage, scheduledSlotLine } from '../../../src/providers/trigger-envelope-core.js'
import { buildScheduledSessionMessage } from '../../../src/core/routines/trigger-envelope.js'
import { slotWords } from '../../../src/core/cron/trigger-timing.js'

const SLOT = Date.parse('2030-01-15T03:00:00Z') // Jan 14, 10:00 PM in ZONE: the local date differs from the UTC date
const ZONE = 'America/New_York'

describe('a scheduled run names its slot', () => {
  it('in the routine\'s zone, with the date, on time or late', () => {
    expect(slotWords(SLOT, ZONE)).toBe('Jan 14, 2030, 10:00 PM EST')
    const onTime = buildScheduledMessage('Garden daily seed list', 'Write today\'s seed list.', { dueAtMs: SLOT, deliveredAtMs: SLOT + 30_000, tz: ZONE })
    expect(onTime).toContain('This run stands for the slot of Jan 14, 2030, 10:00 PM EST')
    expect(onTime).not.toContain('late.')
    const late = buildScheduledMessage('Garden daily seed list', 'Write today\'s seed list.', { dueAtMs: SLOT, deliveredAtMs: SLOT + 100 * 60_000, tz: ZONE })
    expect(late).toContain('Jan 14, 2030, 10:00 PM EST')
    expect(late).toContain('arrives 2h late')
    // No slot known: the prompt alone, as before.
    expect(buildScheduledMessage('x', 'Run.')).not.toContain('stands for the slot')
  })

  it('a plain run says it once: the clock leads the body with it, the session envelope adds none', () => {
    const job = { name: 'Bakery daily rye order' }
    const body = `${scheduledSlotLine(SLOT, ZONE)}\n\nWrite today's rye order.`
    const msg = buildScheduledSessionMessage(job, body)
    expect(msg.split('stands for the slot').length - 1).toBe(1)
    expect(msg).toContain('Jan 14, 2030, 10:00 PM EST')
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
          for (const m of src.matchAll(/\b(buildScheduledMessage)\(/g)) {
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
    // slotNamed: its body already leads with the clock's slot line (cron/timer.ts).
    for (const c of calls) expect(c, c).toMatch(/dueAtMs|slotMs|slotNamed/)
    // The clock's lead and a host's start name it too.
    expect(fs.readFileSync(path.join(root, 'src/core/cron/timer.ts'), 'utf-8')).toMatch(/runCtx\.slotMs !== undefined \? `\$\{scheduledSlotLine\(runCtx\.slotMs, tz\)\}/)
    expect(fs.readFileSync(path.join(root, 'src/providers/clock-host-start-core.ts'), 'utf-8')).toMatch(/firstMessage: `\$\{spec\.message\}\\n\\n\$\{scheduledSlotLine\(slotMs, def\.tz\)\}`/)
  })
})
