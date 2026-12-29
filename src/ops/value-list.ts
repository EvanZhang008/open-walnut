/**
 * A key that takes a comma list of set words ("todo,in_progress"), checked where the op reads it.
 *
 * As a plain string such a key let every word through to the route, whose refusal said only
 * "Unknown completion value: all" (2026-12-27: one loop over 12 projects sent it 12 times and rang
 * "Agents often call a tool wrong"). Here a wrong word is refused with the words the key takes, and
 * "all", which can only mean no filter, reads as the key left out.
 *
 * Every comma list key takes a real list too (commaList, valueList): agents write a filter of several
 * values as a list, as most tools take one (2026-12-29: one agent sent task_list `phases: ["TODO"]`
 * and `phase` from a loop that printed no refusal, and read "0 tasks" nine times).
 * Guard: tests/ops/value-list-keys.test.ts.
 */
import { z } from 'zod'
import { LIST_MAX } from '../lib/zod-rules.js'

/** One text with commas, or a list. */
const textOrList = (max: number) => z.union([z.string().max(max), z.array(z.string().max(max)).max(LIST_MAX)])

/** A comma list of open values (ids, names, tags), read as the one comma-separated text its route takes. */
export function commaList(max = 20_000) {
  return textOrList(max).transform((given, ctx): string => {
    if (typeof given === 'string') return given
    const holds = given.find((v) => v.includes(','))
    if (holds === undefined) return given.join(',')
    ctx.addIssue({ code: 'custom', message: `${JSON.stringify(holds)} holds a comma, which divides the values here: ask for it in a call of its own` })
    return z.NEVER
  })
}

const EVERY = new Set(['all', 'any', '*'])

/** `same`: other words that mean one of `values` for certain (done = complete). Case is ignored. */
export function valueList(values: readonly string[], same: Readonly<Record<string, string>> = {}) {
  const known = new Map([...values.map((v) => [v.toLowerCase(), v] as const), ...Object.entries(same)])
  return textOrList(500).transform((given, ctx): string | undefined => {
    const words = String(given).split(',').map((w) => w.trim()).filter(Boolean)
    const wrong = words.filter((w) => !EVERY.has(w.toLowerCase()) && !known.has(w.toLowerCase()))
    if (wrong.length) {
      ctx.addIssue({
        code: 'custom',
        message: `no such value: ${wrong.map((w) => JSON.stringify(w)).join(', ')}; it takes ${values.join(', ')} (several with commas; leave it out for all)`,
      })
      return z.NEVER
    }
    if (words.some((w) => EVERY.has(w.toLowerCase()))) return undefined
    return words.length ? words.map((w) => known.get(w.toLowerCase())!).join(',') : undefined
  })
}
