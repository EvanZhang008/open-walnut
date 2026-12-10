/**
 * The class "something he did not do moved a card he is looking at" (experiment threads_feed_stable)
 * is measured by the feed probe (tests/e2e/browser/thread-feed-stable.spec.ts): every kind of change
 * x where he is x where he scrolled. This guard keeps its list of changes whole, by what each change
 * really calls, never by a label: every kind of thread change the server announces (src/core/
 * event-types.ts OrgThreadsChangedEvent `kind`) is driven by some change of the probe through that
 * kind's own writer (WRITERS: the probe's helper, and the server route the helper calls), or is named
 * here as standing in for a driven kind with the reason (STAND_INS: a writer no test can reach
 * through a route, whose effect on the list's rows is the same). A new kind fails here until one of
 * the two names it. Both lists are read from the source (tests/helpers/source-literals.ts).
 */
import fs from 'node:fs'
import { describe, expect, it } from 'vitest'
import { blankComments, quotedStrings, sourceLiterals } from '../helpers/source-literals'

const read = (f: string) => fs.readFileSync(`${process.cwd()}/${f}`, 'utf8')

/** The string members of the `kind:` union inside `interface <name> { ... }` of `src`. */
function kindUnion(src: string, name: string): string[] {
  const text = blankComments(src)
  const start = text.indexOf(`export interface ${name} {`)
  expect(start, `${name} is declared`).toBeGreaterThan(-1)
  const body = text.slice(start, text.indexOf('\n}', start))
  const line = body.split('\n').find((l) => /^\s*kind:/.test(l))
  expect(line, `${name} has a kind`).toBeTruthy()
  return quotedStrings(line!)
}

/** Each kind's writer: the probe helper a change must call, and the route (a literal of the helper's body) it goes through. */
const WRITERS: Record<string, { helper: string; route: string }> = {
  opened: { helper: 'nodeThread', route: '/threads/open' },
  updated: { helper: 'patchThread', route: "'patch'" },
  filed: { helper: 'fileHis', route: '/threads' },
  split: { helper: 'splitOut', route: '/split' },
  moved: { helper: 'moveIn', route: '/move' },
  merged: { helper: 'mergeInto', route: 'merge_into' },
}
/** Kinds no route of a test reaches, each with the driven kind whose rows change the same way. */
const STAND_INS: Record<string, { as: string; why: string }> = {
  swept: { as: 'updated', why: 'a sweep closes threads the store finds settled; each card leaves as a close does' },
  answered: { as: 'updated', why: 'an answer read from the chat is written on its card, as a reply is' },
  below: { as: 'opened', why: 'a thread of a task below arrives in the list as a new card does' },
  'cards-read': { as: 'updated', why: 'a turn end re-reads the list; the reconnect change re-reads it with a new card and a grown one' },
  marked: { as: 'updated', why: 'a turn\'s marks only (src/lib/threads-change.ts): the Threads page skips it and no card moves, at most what an update moves' },
}

/** The probe's changes, each as its source block: its `drives` and the text of the object. */
function changesOf(src: string): Array<{ name: string; drives: string[]; body: string }> {
  const text = blankComments(src)
  const list = text.slice(text.indexOf('export const CHANGES'), text.indexOf('\n]\n', text.indexOf('export const CHANGES')))
  return list.split(/\n {2}\{\n/).slice(1).map((body) => {
    const name = sourceLiterals(body).find((l) => l.quote === "'")?.value ?? ''
    const m = /\bdrives: \[([^\]]*)\]/.exec(body)
    return { name, drives: m ? quotedStrings(m[1]!) : [], body }
  })
}

/** The body of the helper `<name>` in `src` (a function, or a const arrow up to the next export). */
function helperBody(src: string, name: string): string {
  const text = blankComments(src)
  const start = text.search(new RegExp(`export (async )?function ${name}\\(|export const ${name} = `))
  expect(start, `${name} is a helper of the probe`).toBeGreaterThan(-1)
  const ends = [text.indexOf('\n}', start), text.indexOf('\nexport ', start + 1)].filter((i) => i > -1)
  return text.slice(start, ends.length ? Math.min(...ends) : undefined)
}

/** `name` and every helper of `src` that calls it, directly or through another (writeLive calls patchThread). */
function callersOf(src: string, name: string): string[] {
  const text = blankComments(src)
  const defs = [...text.matchAll(/^(?:export )?(?:async function |function |const )(\w+)/gm)].map((m) => ({ name: m[1]!, at: m.index! }))
  const bodies = defs.map((d, i) => ({ name: d.name, body: text.slice(d.at, defs[i + 1]?.at ?? text.indexOf('export const CHANGES')) }))
  const out = new Set([name])
  for (let grew = true; grew;) {
    grew = false
    for (const b of bodies) if (!out.has(b.name) && [...out].some((n) => new RegExp(`\\b${n}\\(`).test(b.body))) { out.add(b.name); grew = true }
  }
  return [...out]
}

describe('the feed probe drives every kind of thread change through its own writer', () => {
  const kinds = kindUnion(read('src/core/event-types.ts'), 'OrgThreadsChangedEvent')
  const changesSrc = read('tests/e2e/browser/thread-feed-stable-changes.ts')
  const helpersSrc = `${changesSrc}\n${read('tests/e2e/browser/threads-hold-changes.ts')}`
  const changes = changesOf(changesSrc)

  it('finds the kinds the server announces and the probe\'s changes', () => {
    expect(kinds).toContain('opened')
    expect(kinds).toContain('moved')
    expect(changes.length).toBeGreaterThanOrEqual(10)
    expect(changes.every((c) => c.name && c.drives.length)).toBe(true)
  })

  it('every kind is driven by a change, or stands in for one that is, never both and never neither', () => {
    const driven = new Set(changes.flatMap((c) => c.drives))
    for (const k of kinds) {
      expect(!!WRITERS[k] !== !!STAND_INS[k], `${k}: a writer of the probe or a stand-in, one of the two`).toBe(true)
      if (WRITERS[k]) expect(driven.has(k), `${k} is driven by some change`).toBe(true)
      else expect(driven.has(STAND_INS[k]!.as), `${k} stands in for ${STAND_INS[k]!.as}, which is driven`).toBe(true)
    }
    expect([...Object.keys(WRITERS), ...Object.keys(STAND_INS)].sort()).toEqual([...kinds].sort())
  })

  it('a change that says it drives a kind calls that kind\'s writer, and each writer goes through its route', () => {
    for (const c of changes) {
      for (const k of c.drives) {
        const w = WRITERS[k]
        expect(w, `${c.name}: ${k} has a writer`).toBeTruthy()
        const via = callersOf(changesSrc, w!.helper)
        expect(via.some((n) => new RegExp(`\\b${n}\\(`).test(c.body)), `${c.name} calls ${w!.helper} (${k}), itself or through ${via.slice(1).join(', ') || 'no helper'}`).toBe(true)
      }
    }
    for (const [k, w] of Object.entries(WRITERS)) expect(helperBody(helpersSrc, w.helper), `${w.helper} (${k}) goes through ${w.route}`).toContain(w.route)
  })

  it('the probe\'s own Kind type is the same union', () => {
    const line = blankComments(changesSrc).split('\n').find((l) => l.startsWith('export type Kind = '))
    expect(line).toBeTruthy()
    expect(quotedStrings(line!).sort()).toEqual([...kinds].sort())
  })
})
