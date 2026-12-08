/**
 * Every leave or stay class, test id or attribute a test names is one the web still draws (2026-12-08:
 * the striped grey box of a leave, `.thread-leaving-fill`, was retired from web/src the day before;
 * two browser specs still waited for it and went red on main, a quick-tier run never noticed).
 *
 * Read from the source, comments left out: the names of the leave's families (`thread-leaving*`,
 * `thread-entry-leaving`, `thread-ack-stay*` and `data-ack-stay*`, `data-leaving`, `data-copy*`, `data-stay*`) that web/src writes,
 * and every one a test under tests/ names. A name no longer in web/src is either RETIRED, with every
 * file that still names it listed and how it uses it (only to check it is never drawn), or the test
 * that names it fails here. Retiring a name therefore means reading each of those files.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { blankComments } from '../helpers/source-literals'

const files = (dir: string, ext: RegExp): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
  const p = path.join(dir, e.name).split(path.sep).join('/')
  return e.isDirectory() ? (e.name === 'node_modules' ? [] : files(p, ext)) : ext.test(e.name) ? [p] : []
})

/**
 * A name of the leave's families: a class or test id (`.ack-stay-box`, `"thread-leaving"`) or an
 * attribute. A module path (`/ack-stay'`, `ack-stay.ts`) and a longer name it is part of
 * (`threads_ack_stays`, `thread-ack-stays.spec`) are not one.
 */
const NAME = /(?<![\w-])(?<![\w.-]\/)((?:thread-leaving|thread-entry-leaving|(?:thread-|data-)?ack-stay)(?:-[a-z]+)*|data-(?:leaving|copy|stay)(?:-[a-z]+)*)(?![\w-]|\.(?:tsx?|css|test|spec)\b)/g
/** dataset.leaving and friends write the same attribute as `data-leaving`. */
const DATASET = /\bdataset\.((?:leaving|copy|stay|ackStay)[A-Za-z]*)\b/g
const kebab = (s: string) => s.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)

function namesIn(src: string): Set<string> {
  const out = new Set<string>()
  for (const m of src.matchAll(NAME)) out.add(m[1]!)
  for (const m of src.matchAll(DATASET)) out.add(`data-${kebab(m[1]!)}`)
  return out
}

const WEB = files('web/src', /\.(tsx?|css)$/)
const drawn = new Set<string>()
for (const f of WEB) for (const n of namesIn(blankComments(fs.readFileSync(f, 'utf8')))) drawn.add(n)

/** This file, which names retired ones on purpose. */
const SELF = 'tests/web/leave-class-names-guard.test.ts'
const TESTS = files('tests', /\.(tsx?|mjs)$/).filter((f) => f !== SELF)
const named = new Map<string, Set<string>>()
for (const f of TESTS) {
  for (const n of namesIn(blankComments(fs.readFileSync(f, 'utf8')))) {
    if (!named.has(n)) named.set(n, new Set())
    named.get(n)!.add(f)
  }
}

/**
 * Names the web drew once and draws no more, each with every test file that still names it and how.
 * A file listed here may name it only to check it is never in the page.
 */
const RETIRED: Record<string, { gone: string; files: Record<string, string> }> = {
  'thread-leaving-fill': {
    gone: '2026-12-07: the striped grey box over a leaving card or box (leave-motion.ts, one fade where it stands)',
    files: {
      'tests/web/leave-motion-overlap.test.ts': 'no layer over a card or its copy',
      'tests/web/leave-motion-hold.test.ts': 'no grey box over a held copy',
      'tests/web/thread-leave-one-rule-guard.test.ts': 'no file of the web draws it',
      'tests/e2e/browser/thread-close-motion-helpers.ts': 'a copy\'s layer in each frame, judged absent by expectFadesInPlace',
      'tests/e2e/browser/thread-close-motion.spec.ts': 'absent over every copy and a refused close',
      'tests/e2e/browser/thread-close-motion-own-rows.spec.ts': 'a frame with it fails the fade',
      'tests/e2e/browser/thread-card-boxes.spec.ts': 'nothing drawn over the summary box\'s copy',
      'tests/e2e/browser/thread-leave-stay-helpers.ts': 'counted over every walk, judged zero',
      'tests/e2e/browser/thread-ack-grey-look.spec.ts': 'counted over the walk, judged zero',
      'tests/e2e/browser/thread-reply-entries.spec.ts': 'nothing drawn over an answer\'s copy or a card\'s',
    },
  },
  'thread-leaving-label': {
    gone: '2026-12-07: the words on the striped grey box',
    files: {
      'tests/web/leave-motion-overlap.test.ts': 'no words over a copy',
      'tests/web/leave-motion-hold.test.ts': 'no words over a held copy',
      'tests/web/thread-leave-one-rule-guard.test.ts': 'no file of the web draws it',
    },
  },
}

describe('a test names only the leave classes the web draws', () => {
  it('the families are read: the web draws its leave and stay names', () => {
    for (const n of ['thread-leaving', 'thread-entry-leaving', 'thread-ack-stay-label', 'data-ack-stay', 'data-ack-stay-box', 'data-leaving', 'data-copy']) expect(drawn.has(n), n).toBe(true)
    expect(named.size).toBeGreaterThan(5)
  })

  it('every leave or stay name a test uses is drawn by web/src, or retired with its files listed', () => {
    const unknown = [...named].filter(([n]) => !drawn.has(n) && !RETIRED[n]).map(([n, where]) => `${n}: ${[...where].sort().join(', ')}`)
    expect(unknown, 'named by a test, drawn nowhere in web/src: the test waits for a look that is gone').toEqual([])
  })

  for (const [n, r] of Object.entries(RETIRED)) {
    it(`retired ${n} (${r.gone}): drawn nowhere, and named only by the files that check it is gone`, () => {
      expect(drawn.has(n), `${n} is drawn again: take it off RETIRED`).toBe(false)
      expect([...(named.get(n) ?? [])].sort()).toEqual(Object.keys(r.files).sort())
    })
  }
})
