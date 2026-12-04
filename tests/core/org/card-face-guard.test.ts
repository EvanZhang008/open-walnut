/**
 * Class guard: the face the card read (card-full.ts answeredFace) holds every drawn field of the web
 * card that carries words (2026-12-03: "your two sentences" were rows the card drew, a short name was
 * spelled out in a title the card drew, and the model was given neither). Found from the source of the
 * components that draw a thread's card: each field they read of the thread (`t.x`), of his messages
 * (`m.x`), of an entry (`e.x`), of a holding row (`h.x`) and of the parent line (`line.x`) is either
 * carried by a part of the face (named, and the part must exist), or cannot explain a referent (an id,
 * a time, a flag, a count), or is words the face does not carry yet, each with its reason. A new drawn
 * field fails here until it is classed; a class that no source reads any more fails too.
 * One builder: no other code builds the face of an answered card or reads it with its rules.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const REPO = path.resolve(__dirname, '../../..')
const read = (p: string) => fs.readFileSync(path.join(REPO, p), 'utf8')
const WEB = 'web/src/components/org/'

/** The components that draw a thread's card, and the variable each reads the thread's data through. */
const DRAWN: ReadonlyArray<{ file: string; vars: readonly string[] }> = [
  { file: `${WEB}OrgThreads.tsx`, vars: ['t', 'm'] },
  { file: `${WEB}thread-card-text.tsx`, vars: ['m'] },
  { file: `${WEB}ThreadParentLine.tsx`, vars: ['t', 'line'] },
  { file: `${WEB}thread-reply-entries.tsx`, vars: ['t', 'm', 'e', 'h'] },
]

/** Words the face carries: the part of the face (a label cardFaceText writes) that holds them. */
const CARRIED: Record<string, string> = {
  't.title': 'Title: ',
  't.reply': 'Summary:',
  't.opener': 'Summary:',
  't.follows': 'Asks again about: ',
  't.movedFrom': 'Moved here from: ',
  'line.title': 'Part of: ',
  'm.text': 'His messages (rows on the card):',
  'm.about': 'His messages (rows on the card):',
  'h.messages': 'His messages (rows on the card):',
  'e.text': 'Summary:',
  'e.earlier': 'Earlier (older words the summary replaced):',
}

/** Fields that cannot explain a referent: ids, times, flags, counts, fixed labels. */
const CANNOT_EXPLAIN = new Set([
  't.id', 't.closed', 't.owner', 't.watched', 't.updatedAt', 't.state', 't.snoozed', 't.ackedAt',
  // A merged record is drawn as one quiet line, never as a card (and never read: a read needs it open).
  't.mergedInto',
  // Only its length is read (the Split out button and the count line), never its words.
  't.messages',
  // His pictures are paths; a message of only a picture reads "A picture" in the face.
  'm.id', 'm.via', 'm.readAt', 'm.images',
  'e.kind', 'e.at', 'e.key', 'e.ackId', 'e.described', 'e.exchange',
  'h.n', 'line.id', 'line.walnut', 'line.linkable',
])

/**
 * Drawn words the face does not carry, each with why that is so for now. Counts only fall: a field
 * moves to CARRIED when its words reach the face.
 */
const NOT_CARRIED: Record<string, string> = {
  't.movedTo': 'drawn on a closed card only; a read needs the card open (card-full.ts putsInSight)',
  't.askedIn': 'the card draws the task it was asked in instead of its body; the title of a task, never a reading of the card itself',
  't.heldAsk': 'projected on a card that waits on him (needs), never on an answered one',
  't.tasks': 'chips of the tasks it names, titled from the task store: a name by id, as "a task named by its title" is never a gap',
  'e.previous': 'what the card said before an answer, folded under it: older words, which the "Earlier" rule says are never a gap',
  'h.answer': 'holding words from a line still at work (isInterim): no result, nothing a summary leans on',
}

function drawnFields(): Map<string, string> {
  const out = new Map<string, string>()
  for (const { file, vars } of DRAWN) {
    const s = read(file)
    for (const v of vars) {
      for (const m of s.matchAll(new RegExp(`(?<![\\w.])${v}\\.([A-Za-z_]\\w*)`, 'g'))) out.set(`${v}.${m[1]}`, file)
    }
  }
  return out
}

describe('what the web card draws of a thread is in the face the card read, or cannot explain a referent', () => {
  const drawn = drawnFields()

  it('finds the fields the components read (a guard that finds nothing guards nothing)', () => {
    for (const k of ['t.title', 't.reply', 't.movedFrom', 'line.title', 'm.text', 'e.text', 't.id']) expect(drawn.has(k), k).toBe(true)
  })

  it('every drawn field is carried, cannot explain a referent, or is named as not carried', () => {
    const unclassed = [...drawn].filter(([k]) => !(k in CARRIED) && !CANNOT_EXPLAIN.has(k) && !(k in NOT_CARRIED)).map(([k, f]) => `${k} (${f})`)
    expect(unclassed, 'a field the web card draws that the face does not carry: add its words to answeredFace (card-face.ts) or class it here with its reason').toEqual([])
  })

  it('no class names a field no component reads any more', () => {
    const stale = [...Object.keys(CARRIED), ...CANNOT_EXPLAIN, ...Object.keys(NOT_CARRIED)].filter((k) => !drawn.has(k))
    expect(stale).toEqual([])
  })

  it('a field is in one class only', () => {
    const all = [...Object.keys(CARRIED), ...CANNOT_EXPLAIN, ...Object.keys(NOT_CARRIED)]
    expect(all.filter((k, i) => all.indexOf(k) !== i)).toEqual([])
  })

  it('each carried field names a part that cardFaceText writes', () => {
    const whole = read('src/core/org/card-whole.ts')
    for (const [field, label] of Object.entries(CARRIED)) expect(whole, `${field}: ${label}`).toContain(label.replace(/\n/g, '\\n'))
  })

  it('the words not carried only fall: no new entry without a reason on the list', () => {
    expect(Object.keys(NOT_CARRIED).length).toBeLessThanOrEqual(6)
    for (const why of Object.values(NOT_CARRIED)) expect(why.length).toBeGreaterThan(20)
  })
})

describe('one builder of the answered card\'s face for every door', () => {
  const walk = (dir: string): string[] => fs.readdirSync(path.join(REPO, dir), { withFileTypes: true })
    .flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : e.name.endsWith('.ts') ? [path.join(dir, e.name)] : []))
  const sources = walk('src').map((f) => ({ f, s: read(f) }))

  it('answeredFace and the answered rules are used by card-full.ts alone, in one read', () => {
    for (const { f, s } of sources.filter((x) => x.f !== 'src/core/org/card-full.ts')) {
      expect(s, f).not.toMatch(/\bansweredFace\(|\bFULL_ANSWERED_RULES\b/)
    }
    const full = read('src/core/org/card-full.ts')
    expect(full.match(/answeredFace\(/g)!.filter(Boolean).length).toBe(2) // its definition and its one call
    expect(full.match(/rules: FULL_ANSWERED_RULES/g)).toHaveLength(1)
  })

  it('the parts of the face beyond the card\'s own words come from card-face.ts only', () => {
    for (const { f, s } of sources.filter((x) => !['src/core/org/card-face.ts', 'src/core/org/card-full.ts', 'src/core/org/card-whole.ts'].includes(x.f))) {
      expect(s, f).not.toMatch(/\bhisRows\b|\bhisRowsOnCard\b|\brelatedTitles\b|\basksAgainAbout\b/)
    }
  })
})
