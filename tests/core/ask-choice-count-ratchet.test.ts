/**
 * A question the user answers with one click may offer ONE option (2026-11-30: a task asking the
 * user to say "I am ready" had to make up a second answer, "not today, try tomorrow", because
 * task_report_set's ask_kind single took 2 to 5 options). The count is one rule,
 * src/core/ask-choice-count.ts (choiceCountHolds), for every door that takes a choice's options and
 * every reader that shows them.
 *
 * Two guards:
 *  - every door below takes a one-option choice and keeps it as one button;
 *  - no source file states or checks a minimum of two options of its own (a new door with
 *    `options.length < 2`, `.min(2)` on options, or "2 to 5 options" in a prompt fails here: ask
 *    choiceCountHolds instead).
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { ASK_OPTIONS_MAX, ASK_OPTIONS_MIN, choiceCountHolds } from '../../src/core/ask-choice-count.js'
import { askFormFrom } from '../../src/core/user-status.js'
import { reportOfChange } from '../../src/core/sessions/report-set.js'
import { readStatusReport } from '../../src/core/session-hooks/builtins.js'
import { checkChoiceCount, storedOptions } from '../../src/core/ask-options.js'
import { threadOptionsOf } from '../../src/core/org/thread-options.js'
import { lacksOptions } from '../../src/core/org/thread-options.js'
import { personLetterVerdict } from '../../src/core/router/person-gate.js'
import { readAskForm } from '../../web/src/components/org/org-ask-form.js'
import { getOp } from '../../src/ops/index.js'

const NOW = Date.parse('2026-11-30T12:00:00Z')
const ONE = 'I am ready'

describe('one rule for how many options a choice offers', () => {
  it('one to five', () => {
    expect([ASK_OPTIONS_MIN, ASK_OPTIONS_MAX]).toEqual([1, 5])
    expect([0, 1, 5, 6].map((n) => choiceCountHolds(n))).toEqual([false, true, true, false])
    expect(choiceCountHolds(5, 4)).toBe(false)
  })
})

describe('every door takes a one-button question', () => {
  it('task_report_set (a lead, VP, Main or person sets the ask)', () => {
    const r = reportOfChange({ state: 'needs', ask: 'Start the session test now?', ask_kind: 'single', ask_options: [ONE] }, 'human', undefined, NOW)
    expect(r).toMatchObject({ ask_kind: 'single', ask_options: [{ id: 'o1', label: ONE }] })
    // One to pick several from is the one button: a single.
    expect(reportOfChange({ state: 'needs', ask: 'Start?', ask_kind: 'multi', ask_options: [ONE] }, 'human', undefined, NOW).ask_kind).toBe('single')
    // The op's own schema lets it through too.
    const input = z.object(getOp('task_report_set')!.input)
    expect(input.safeParse({ id: 'abc', report: { state: 'needs', ask: 'Start?', ask_kind: 'single', ask_options: [{ label: ONE }] } }).success).toBe(true)
  })

  it('the turn-end self-report', () => {
    const r = readStatusReport(`FOR_USER_STATE: needs-you\nFOR_USER_ASK: Start the session test now?\nFOR_USER_ASK_OWN: user_own: only he can sit at the device\nFOR_USER_ASK_KIND: single\nFOR_USER_ASK_OPTIONS: ${ONE} (recommended)`, new Date(NOW))
    expect(r).toMatchObject({ ask_kind: 'single', ask_options: [{ label: ONE, recommended: true }] })
    const multi = readStatusReport(`FOR_USER_STATE: needs-you\nFOR_USER_ASK: Start?\nFOR_USER_ASK_OWN: user_own: only he can sit at the device\nFOR_USER_ASK_KIND: multi\nFOR_USER_ASK_OPTIONS: ${ONE}`, new Date(NOW))
    expect(multi).toMatchObject({ ask_kind: 'single', ask_options: [{ label: ONE }] })
  })

  it('a thread (thread_update, thread_create, a card line) and its stored options', () => {
    expect(threadOptionsOf([ONE])).toEqual([{ id: 'o1', label: ONE }])
    expect(() => checkChoiceCount([{ id: 'o1', label: ONE }], 'options')).not.toThrow()
    expect(storedOptions([{ id: 'o1', label: ONE }])).toEqual([{ id: 'o1', label: ONE }])
    expect(lacksOptions([{ id: 'o1', label: ONE }], 'outward')).toBe(false)
    for (const name of ['thread_update', 'thread_create']) {
      const input = z.object(getOp(name)!.input).partial()
      expect(input.safeParse({ options: [{ label: ONE }] }).success, name).toBe(true)
    }
  })

  it('the router\'s question card', () => {
    const v = personLetterVerdict({
      subject: 'Lease renewal', preview: 'Sign by Dec 10', reason: 'only he signs', text: 'only he signs',
      ask: 'Sign the dock lease renewal before it lapses?', deadline: '2026-12-10',
      onlyPerson: 'Only he can sign the lease, and the landlord writes nowhere else.', options: [{ label: 'I will sign it today' }],
    }, NOW)
    expect(v.send).toBe(true)
    expect(z.object(getOp('router_route')!.input).partial().safeParse({ options: [{ label: 'I will sign it today' }] }).success).toBe(true)
  })

  it('the readers that show it: the server\'s askForm and the web\'s', () => {
    expect(askFormFrom('Start?', 'single', [ONE])).toMatchObject({ kind: 'single', options: [{ id: 'o1', label: ONE }] })
    expect(askFormFrom('Start?', 'single', []).kind).toBe('text')
    expect(readAskForm({ askForm: { summary: 'Start?', kind: 'single', options: [{ id: 'o1', label: ONE }] } }))
      .toEqual({ summary: 'Start?', kind: 'single', options: [{ id: 'o1', label: ONE }] })
    expect(readAskForm({ askForm: { summary: 'Start?', kind: 'multi', options: [{ id: 'o1', label: ONE }] } })?.kind).toBe('single')
  })
})

// A minimum of two options, checked or stated: a length test against 2 on options, zod's .min(2)
// on options, a "2 to 5" / "two to four" range of options or answers in a prompt or comment.
const MIN_TWO: readonly RegExp[] = [
  /\b(?:options|choices|opts|ask_options)\??\.length\s*(?:<\s*2|>=\s*2|<=\s*1|>\s*1)\b/,
  /length\s*(?:<|>=)\s*2\b.*ASK_OPTIONS_MAX/,
  /!\s*(?:options|choices|opts)\[1\]/,
  /\boptions\b.*\.min\(2\)/,
  /\b2 to (?:5|4|\$\{ASK_OPTIONS_MAX\}|ASK_OPTIONS_MAX)\b.*\b(?:options?|answers|choices)\b/i,
  /\b(?:options?|choice|answers)\b.*\b2 to (?:5|4|\$\{ASK_OPTIONS_MAX\}|ASK_OPTIONS_MAX)\b/i,
  /\btwo to (?:four|five) (?:answers|options|choices)\b/i,
  /\btwo or more (?:options|choices|answers)\b/i,
]

const ROOT = path.resolve(import.meta.dirname, '../..')
function sources(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'dist') continue
    const p = path.join(dir, name)
    if (statSync(p).isDirectory()) sources(p, out)
    else if (/\.(?:ts|tsx|mjs|md|swift)$/.test(name) && !/\.(?:test|generated)\./.test(name) && !/Tests?\.swift$/.test(name)) out.push(p)
  }
  return out
}

describe('no door keeps a minimum of two of its own', () => {
  it('src/, web/src/, the API docs and the phone never check or state two options as the least', () => {
    const hits: string[] = []
    const roots = ['src', 'web/src', 'docs/reference', 'ios-native/Walnut'].map((d) => path.join(ROOT, d))
    for (const file of roots.flatMap((r) => sources(r))) {
      readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
        if (MIN_TWO.some((re) => re.test(line))) hits.push(`${path.relative(ROOT, file)}:${i + 1}: ${line.trim().slice(0, 160)}`)
      })
    }
    expect(hits, 'a choice takes 1 to 5 options: ask choiceCountHolds (src/core/ask-choice-count.ts)').toEqual([])
  })

  it('the scan sees the shapes the old doors had', () => {
    for (const line of [
      'if (choice && (options.length < 2 || options.length > ASK_OPTIONS_MAX)) {',
      'return list.length >= 2 && list.length <= ASK_OPTIONS_MAX ? list : undefined;',
      'options: z.array(OPTION).min(2).max(4).optional()',
      'FOR_USER_ASK_OPTIONS: single or multi only: 2 to 5 options worth choosing',
      "options=\"Larch; Oak\" (2 to 5, your pick first)",
      "describe('for_user: two to four answers, your pick first')",
      '/** Two to four answers, the router\'s pick first. */',
      'if (options.length <= 1) return null',
      'export const holdsChoices = (options: unknown): boolean => Array.isArray(options) && options.length >= 2;',
    ]) expect(MIN_TWO.some((re) => re.test(line)), line).toBe(true)
  })
})
