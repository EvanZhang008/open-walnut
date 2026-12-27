/**
 * The org prompt with the experiment brief_off off is byte for byte what it was before the
 * experiment (src/core/sessions/session-context.ts ORG_MANUALS): the away rule, the Brief rules,
 * the Threads rules and the walnut-about rule, in that order and nothing else. On, the Brief and
 * Threads rules give way to their shorter off lines, and switching back gives the same bytes again.
 */
import { afterEach, describe, expect, it } from 'vitest'
import {
  AWAY_INBOX_LINE, BRIEF_LINE, BRIEF_OFF_LINE, MESSAGE_ABOUT_LINE, THREADS_RULE_FORMS, orgRoleParts, withSaid,
} from '../../../src/core/sessions/session-context.js'
import { setBriefOff } from '../../../src/core/org/brief-off.js'

const THREADS_LINE = withSaid(THREADS_RULE_FORMS.org!)
const THREADS_OFF_LINE = withSaid(THREADS_RULE_FORMS['org, Brief off']!)
const OLD_MANUALS = AWAY_INBOX_LINE + BRIEF_LINE + THREADS_LINE + MESSAGE_ABOUT_LINE
const roles = [{ org_role: 'main' }, { org_role: 'lead', project: 'Garden', org_name: 'Garden lead' }]
const role = (task: (typeof roles)[number]) => orgRoleParts(task)[0]![1]

afterEach(() => setBriefOff(false))

describe('the org prompt and brief_off', () => {
  it('off: the manuals are the old string exactly; on: the off lines, shorter; off again: the same bytes', () => {
    for (const task of roles) {
      setBriefOff(false)
      const off = role(task)
      expect(off).toContain(OLD_MANUALS)
      // The off line is the Brief rules' own memory tail (OWN_MEMORY_RULE): only there.
      expect(BRIEF_LINE.endsWith(BRIEF_OFF_LINE)).toBe(true)
      expect(off.replace(BRIEF_LINE, '')).not.toContain(BRIEF_OFF_LINE)
      expect(off).not.toContain(THREADS_OFF_LINE)
      setBriefOff(true)
      const on = role(task)
      expect(on).toContain(AWAY_INBOX_LINE + BRIEF_OFF_LINE + THREADS_OFF_LINE + MESSAGE_ABOUT_LINE)
      expect(on).not.toContain(BRIEF_LINE)
      expect(on.length).toBeLessThan(off.length)
      expect(on.replace(BRIEF_OFF_LINE + THREADS_OFF_LINE, BRIEF_LINE + THREADS_LINE)).toBe(off)
      setBriefOff(false)
      expect(role(task)).toBe(off)
    }
  })
})
