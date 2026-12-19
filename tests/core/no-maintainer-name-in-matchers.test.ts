/**
 * Walnut is installed by anyone: no string or pattern in its code names one person (2026-12-19: the readback
 * check's rule citations matched "evan's rule" and "evan said", so for any other user it never knew him by name;
 * the step check matched "evan's Chrome" the same way). The user's own name comes from his config
 * (config.user.name, read by core/sessions/reply-language-context.ts currentUserName, split by
 * lib/user-name-words.ts); with none set a matcher knows him as "you".
 *
 * Class guard: every string, template and regular expression literal in src/ and web/src/ (comments aside, where
 * an incident may quote who said what) is free of the maintainer's own names. A name joins MAINTAINER_NAMES when
 * the code once wrote it in.
 */
import { describe, expect, it } from 'vitest'
import path from 'node:path'
import { loadSources } from '../helpers/source-files.js'
import { sourceLiterals } from '../helpers/source-literals.js'

const ROOT = path.resolve(__dirname, '../..')
const MAINTAINER_NAMES = ['evan']
const NAME_RE = new RegExp(`(?<![\\p{L}\\p{N}])(?:${MAINTAINER_NAMES.join('|')})(?![\\p{L}\\p{N}])`, 'iu')

describe('no literal in the code names one person', () => {
  it('src/ and web/src/ hold none of the maintainer\'s names in a string or a pattern', async () => {
    const set = await loadSources(ROOT, ['src', 'web/src'])
    const hits: string[] = []
    for (const f of set.files) {
      const code = set.code(f)
      if (!NAME_RE.test(code)) continue
      for (const lit of sourceLiterals(code)) if (NAME_RE.test(lit.body)) hits.push(`${f}: ${lit.quote}${lit.body.slice(0, 80)}`)
    }
    expect(hits, 'take the user\'s name from his config (currentUserName, lib/user-name-words.ts), never write one in').toEqual([])
  })
  it('the guard sees a name in a pattern and in a string', () => {
    const bodies = sourceLiterals("const a = /evan'?s rule/i; const b = 'as Evan said'; // Evan, 12-15").map((l) => l.body)
    expect(bodies.filter((b) => NAME_RE.test(b))).toHaveLength(2)
  })
})
