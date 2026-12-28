/**
 * A [[link]] is looked up in an index of the notes list, made once for each list
 * (web/src/components/notes/wiki-link/resolve-wiki-link.ts notesBy). It answers as going through the notes
 * one by one does, for the same random names: written so, in any case, with `.md`, by path, by a path from
 * before the move, with a heading, shared by several notes, or no note's at all.
 *
 * Non-ASCII test data is written as escapes: \u7b14\u8bb0 is "note", \u0130 is a capital I whose lower case is two characters.
 */
import { describe, expect, it } from 'vitest'
import { resolveWikiLinkTarget, type WikiLinkResolution } from '../../web/src/components/notes/wiki-link/resolve-wiki-link'
import { movedPath, type MoveMap } from '../../src/core/artifacts/unify/map'
import type { NoteListItem, NotesList } from '../../web/src/api/notes-v2'

/** The rules, one note after another. */
function oneByOne(target: string, list: NotesList, moves: MoveMap | null): WikiLinkResolution {
  const norm = (s: string) => s.replace(/\.md$/i, '').toLowerCase()
  const some = (notes: NoteListItem[]): WikiLinkResolution | null =>
    notes.length === 0 ? null : notes.length === 1 ? { kind: 'resolved', note: notes[0]! } : { kind: 'ambiguous', candidates: notes }
  const find = (name: string): WikiLinkResolution => {
    const t = name.trim()
    if (!t) return { kind: 'unresolved' }
    if (t.includes('/')) {
      for (const p of [movedPath(t, moves), t]) {
        const hit = some(list.notes.filter((n) => norm(n.path) === norm(p)))
        if (hit) return hit
      }
    }
    return some(list.notes.filter((n) => norm(n.title || n.name) === norm(t) || norm(n.name) === norm(t))) ?? { kind: 'unresolved' }
  }
  const whole = find(target)
  if (whole.kind !== 'unresolved') return whole
  const before = /^(.*?\S)#\S/.exec(target.trim())?.[1]
  const found = before ? find(before) : whole
  return found.kind === 'unresolved' && list.unfinished ? { kind: 'unknown' } : found
}

/**
 * Numbers that look random and are the same at every run (mulberry32). Each seed goes its own way: with a plain
 * product past 2^53 all of them ended in one short round, and the later seeds tried the names of the first.
 */
function numbers(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), seed | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32
  }
}
function random(seed: number) {
  const next = numbers(seed)
  return { chance: (p: number) => next() < p, pick: <T,>(of: readonly T[]): T => of[Math.floor(next() * of.length)]! }
}

const WORDS = ['Rose', 'rose', 'Pond', 'C#', 'Bug #1', 'TCP/IP', 'a.md', '\u7b14\u8bb0', '\u0130stanbul', 'constructor', '__proto__', 'x']
const FOLDERS = ['', 'garden/', 'Garden/', 'old/', 'projects/Garden/notes/', 'a/b/']
const MOVES: MoveMap = { exact: { 'old/Rose.md': 'projects/Garden/notes/Pond.md' }, rules: [{ from: 'garden/', to: 'projects/Garden/notes/' }, { from: '', to: 'notes/' }] }

const SEEDS = [1, 2, 3, 4, 5, 6, 7, 8]

describe('a link looked up in the index of the list', () => {
  it('has numbers of its own for each seed', () => {
    const drawn = SEEDS.flatMap((seed) => { const next = numbers(seed); return Array.from({ length: 20_000 }, next) })
    expect(new Set(drawn).size / drawn.length).toBeGreaterThan(0.99)
  })

  it.each(SEEDS)('answers as going through the notes one by one does (seed %i)', (seed) => {
    const { chance, pick } = random(seed)
    const words = () => (chance(0.4) ? `${pick(WORDS)} ${pick(WORDS)}` : pick(WORDS))
    const notes: NoteListItem[] = Array.from({ length: 120 }, () => {
      const name = words().replace('/', '-')
      return { path: `${pick(FOLDERS)}${name}.${chance(0.1) ? 'MD' : 'md'}`, name, ...(chance(0.8) ? { title: chance(0.1) ? '' : words() } : {}) }
    })
    const kinds = new Set<string>()
    for (const unfinished of [undefined, 'scanning', 'indexing'] as const) {
      const list: NotesList = { notes, ...(unfinished ? { unfinished } : {}) }
      for (let i = 0; i < 400; i++) {
        const known = pick(notes)
        let target = chance(0.5) ? pick([known.path, known.name, known.title ?? '', known.path.replace(/\.md$/i, '')]) : `${pick(FOLDERS)}${words()}`
        if (chance(0.2)) target = target.toUpperCase()
        if (chance(0.2)) target = `${target}.md`
        if (chance(0.2)) target = `${target}#${pick(['Part', ' not a heading', ''])}`
        if (chance(0.1)) target = ` ${target} `
        const moves = chance(0.5) ? MOVES : null
        const answer = resolveWikiLinkTarget(target, list, moves)
        kinds.add(answer.kind)
        expect(answer, JSON.stringify(target)).toEqual(oneByOne(target, list, moves))
      }
    }
    expect([...kinds].sort(), 'every answer came up').toEqual(['ambiguous', 'resolved', 'unknown', 'unresolved'])
  })

  it('goes through a list once, for any number of links and names, and through another list anew', () => {
    let looks = 0
    const listOf = (n: number): NotesList => ({ notes: Array.from({ length: n }, (_, i) => ({ path: `note ${i}.md`, name: `note ${i}`, get title() { looks += 1; return `Title ${i}` } })) })
    const list = listOf(50)
    resolveWikiLinkTarget('note 3', list)
    const once = looks
    expect(once).toBeGreaterThan(0)
    for (const target of ['Title 4', 'Title 4#Part', 'nobody', 'nobody#Part', 'a/b/nobody', 'note 49.md']) resolveWikiLinkTarget(target, list)
    expect(looks, 'the same list').toBe(once)
    expect(resolveWikiLinkTarget('nobody', { ...list, notes: [...list.notes, { path: 'nobody.md', name: 'nobody' }] }).kind, 'a list with one more').toBe('resolved')
  })
})
