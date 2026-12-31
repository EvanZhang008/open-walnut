/**
 * Walnut is installed by anyone: no string or pattern in its code names one person, because a matcher with a
 * fixed name fails for every other install. The name comes from config.user.name (read by
 * core/sessions/reply-language-context.ts currentUserName, split by lib/user-name-words.ts); with none set a
 * matcher uses "you".
 *
 * Class guard: every string, template and regular expression literal in src/ and web/src/ (comments aside) is
 * free of the maintainer's own names. A name joins GUARDED_NAMES when the code once wrote it in.
 */
import { describe, expect, it } from 'vitest'
import path from 'node:path'
import { loadSources } from '../helpers/source-files.js'
import { sourceLiterals } from '../helpers/source-literals.js'

const ROOT = path.resolve(__dirname, '../..')
const GUARDED_NAMES = ['evan']
const nameRe = (names: string[]) => new RegExp(`(?<![\\p{L}\\p{N}])(?:${names.join('|')})(?![\\p{L}\\p{N}])`, 'iu')

describe('no literal in the code names one person', () => {
  it('src/ and web/src/ hold no guarded name in a string or a pattern', async () => {
    const re = nameRe(GUARDED_NAMES)
    const set = await loadSources(ROOT, ['src', 'web/src'])
    const hits: string[] = []
    for (const f of set.files) {
      const code = set.code(f)
      if (!re.test(code)) continue
      for (const lit of sourceLiterals(code)) if (re.test(lit.body)) hits.push(`${f}: ${lit.quote}${lit.body.slice(0, 80)}`)
    }
    expect(hits, 'take the name from config.user.name (currentUserName, lib/user-name-words.ts), never write one in').toEqual([])
  })
  it('the guard sees a name in a pattern and in a string', () => {
    const re = nameRe(['alice'])
    const bodies = sourceLiterals("const a = /alice'?s shed/i; const b = 'as Alice wrote'; // Alice, seed list").map((l) => l.body)
    expect(bodies.filter((b) => re.test(b))).toHaveLength(2)
  })
})
