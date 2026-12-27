/**
 * A key that takes a comma list of set words ("todo,in_progress"), checked where the op reads it.
 *
 * As a plain string such a key let every word through to the route, whose refusal said only
 * "Unknown completion value: all" (2026-12-27: one loop over 12 projects sent it 12 times and rang
 * "Agents often call a tool wrong"). Here a wrong word is refused with the words the key takes, and
 * "all", which can only mean no filter, reads as the key left out.
 * Guard: tests/ops/value-list-keys.test.ts.
 */
import { z } from 'zod'

const EVERY = new Set(['all', 'any', '*'])

/** `same`: other words that mean one of `values` for certain (done = complete). Case is ignored. */
export function valueList(values: readonly string[], same: Readonly<Record<string, string>> = {}) {
  const known = new Map([...values.map((v) => [v.toLowerCase(), v] as const), ...Object.entries(same)])
  return z.string().max(500).transform((text, ctx): string | undefined => {
    const words = text.split(',').map((w) => w.trim()).filter(Boolean)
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
