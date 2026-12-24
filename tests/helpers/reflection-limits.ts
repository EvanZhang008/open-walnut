/**
 * The model's answers on what a guidance line forbids (guidance-check.ts), made up for a test. The code has no word
 * list, so a mocked model must say which limits a line sets: `limits` gives, per old line, each limit and the words of
 * the new file that keep it (none: it is gone). A line not named sets none.
 */
import { LIMIT_KEPT_SYSTEM } from '../../src/core/org/reflection/guidance-check.js'

export type SaidLimits = Record<string, Array<{ limit: string; keptBy?: string }>>

const numbered = (block: string): Map<number, string> =>
  new Map(block.split('\n').flatMap((l) => { const m = /^(\d+)\. (.*)$/.exec(l); return m ? [[Number(m[1]), m[2]!] as const] : [] }))

/** The answer to LIMIT_KEPT_SYSTEM for the prompt `user`. */
export function limitsAnswer(user: string, limits: SaidLimits = {}): string {
  const [left, file] = user.split('NEW FILE:') as [string, string]
  const lines = [...numbered(file)]
  return JSON.stringify({ lines: [...numbered(left)].map(([line, text]) => ({
    line,
    limits: (limits[text] ?? []).map((x) => {
      const by = x.keptBy ? lines.find(([, t]) => t.includes(x.keptBy!))?.[0] ?? 0 : 0
      return { limit: x.limit, keptBy: by, words: by ? x.keptBy : '' }
    }),
  })) })
}

/** `model`, answering the question on limits by itself. */
export const withLimits = <A extends unknown[]>(model: (system: string, user: string, ...rest: A) => Promise<string>, limits: SaidLimits = {}) =>
  async (system: string, user: string, ...rest: A): Promise<string> => (system === LIMIT_KEPT_SYSTEM ? limitsAnswer(user, limits) : model(system, user, ...rest))
