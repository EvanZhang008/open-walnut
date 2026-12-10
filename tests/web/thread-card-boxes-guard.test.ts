/**
 * Guard: with threads_card_boxes on, no surface draws a thread card's old numbered rows (his words
 * numbered with a "Follow up" tag, "You asked", the conversation's numbered exchanges), and every
 * kind of thread card draws the one box component (2026-12-05, the user: no numbers, no "You asked",
 * no "Follow up" tag, one box per follow-up). The fold and inner-scroll half of the rule (no box
 * part folds or scrolls inside) is tests/web/thread-card-whole-text.test.ts, which lists the box parts.
 *
 * The class, read from the source of the web (review round 1, S7: no hand-kept surface list, no
 * check that depends on indentation):
 *  - every file that mounts an old row part (ThreadReplyBody, ThreadReplyEntries, ThreadMessageRow,
 *    the conversation's Exchange, ThreadYouAsked): a new one fails until it is listed here;
 *  - the card kinds are the files that mount an old part and define none (the rest are the old
 *    layout's own insides): each reads the switch, mounts ThreadCardBoxes, and every old mount in it
 *    sits in a JSX expression (found by brace counting, at any depth) that is `!boxed && ...` or the
 *    else branch of a `boxed ? <ThreadCardBoxes/> : ...`;
 *  - every surface that draws a thread card (a file mounting a component of a card kind) reaches
 *    the boxes through a card kind.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = path.resolve(import.meta.dirname, '../..')
const ORG = 'web/src/components/org'
const read = (p: string) => fs.readFileSync(path.join(ROOT, p), 'utf8')
// Sorted by name: a directory's own order differs from one file system to the next, and the lists
// below are compared in order (a land that added a file to the folder turned the order on CI's runners).
const walk = (dir: string): string[] => fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })
  .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  .flatMap((e) => (e.isDirectory() ? walk(`${dir}/${e.name}`) : /\.tsx$/.test(e.name) ? [`${dir}/${e.name}`] : []))
/** The source with comments left out, so a mention in a comment is no mount. */
const code = (f: string) => read(f).replace(/\/\*[\s\S]*?\*\//g, '').replace(/\{\/\*[\s\S]*?\*\/\}/g, '').split('\n').map((l) => l.replace(/^\s*\/\/.*$/, '')).join('\n')

// ThreadReplyLive: the words being written, as the old layout's own entry with his message as a numbered row
// (threads_card_stream); a boxed card draws them in a box instead (thread-card-boxes.tsx).
const OLD_PARTS = ['ThreadReplyBody', 'ThreadReplyEntries', 'ThreadMessageRow', 'Exchange', 'ThreadYouAsked', 'ThreadReplyLive'] as const
const MOUNT = new RegExp(`<(${OLD_PARTS.join('|')})\\b`, 'g')
const MOUNT_ONE = new RegExp(`<(${OLD_PARTS.join('|')})\\b`)
const defines = (src: string, name: string) => new RegExp(`function ${name}\\b|const ${name}\\s*=`).test(src)

/** Where the old rows are mounted, and by what. The card kinds gate theirs behind the switch. */
const OLD_MOUNTS: Record<string, string[]> = {
  [`${ORG}/OrgThreads.tsx`]: ['ThreadYouAsked', 'ThreadReplyBody', 'Exchange'],
  [`${ORG}/PoppedThreadCard.tsx`]: ['ThreadReplyBody'],
  // The old layout's own insides: reached only through the gated mounts above.
  [`${ORG}/thread-reply-body.tsx`]: ['ThreadReplyEntries'],
  // The live words are the list's newest row (ThreadReplyLive, with his message as its third ThreadMessageRow), reached only through it.
  [`${ORG}/thread-reply-entries.tsx`]: ['ThreadMessageRow', 'ThreadMessageRow', 'ThreadReplyLive', 'ThreadMessageRow'],
  [`${ORG}/thread-exchange.tsx`]: ['ThreadMessageRow'],
}
const files = walk('web/src')
const sources = new Map(files.map((f) => [f, code(f)]))
const mounters = files.filter((f) => MOUNT_ONE.test(sources.get(f)!))
/** A card kind: mounts an old part, defines none (thread-reply-body.tsx and the rest define the parts they are). */
const CARD_KINDS = mounters.filter((f) => !OLD_PARTS.some((p) => defines(sources.get(f)!, p)))

/** The `{` of every JSX expression around `at`, innermost first (brace counting, strings ignored). */
function enclosingBraces(src: string, at: number): number[] {
  const out: number[] = []
  let depth = 0
  for (let i = at - 1; i >= 0; i--) {
    const ch = src[i]
    if (ch === '}') depth++
    else if (ch === '{') { if (depth === 0) out.push(i); else depth-- }
  }
  return out
}

/** Whether a mount at `at` is drawn only with the switch off: some JSX expression around it, inside the component's return, says so. */
function behindSwitch(src: string, at: number): boolean {
  for (const open of enclosingBraces(src, at)) {
    const expr = src.slice(open, at)
    const lead = expr.slice(0, expr.search(/<|$/))
    // Out of the JSX: a statement block (the component's body) holds no branch of its.
    if (/;|\breturn\b/.test(lead)) return false
    if (/^\{[^?|]*!boxed\s*&&/.test(lead)) return true
    if (/^\{\s*boxed(?:\s*&&\s*\w+)?\s*\?/.test(lead) && /<ThreadCardBoxes\b[\s\S]*:\s*[\s\S]*$/.test(expr)) return true
  }
  return false
}

describe('with threads_card_boxes on, no card draws the old numbered rows', () => {
  it('every mount of an old row part is listed', () => {
    const found: Record<string, string[]> = {}
    for (const f of walk('web/src')) {
      const names = [...code(f).matchAll(MOUNT)].map((m) => m[1])
      if (names.length) found[f] = names
    }
    expect(found, 'a new mount of the old numbered rows: draw ThreadCardBoxes with the switch on, then list it here').toEqual(OLD_MOUNTS)
  })

  it('each card kind reads the switch, mounts the boxes, and puts every old mount behind the switch', () => {
    expect(CARD_KINDS).toEqual([`${ORG}/OrgThreads.tsx`, `${ORG}/PoppedThreadCard.tsx`])
    for (const f of CARD_KINDS) {
      const src = sources.get(f)!
      expect(src, f).toMatch(/useExperimental\('threads_card_boxes'\)/)
      expect(src, f).toMatch(/<ThreadCardBoxes\b/)
      for (const m of src.matchAll(MOUNT)) expect(behindSwitch(src, m.index!), `${f}: <${m[1]}> is drawn with the switch on`).toBe(true)
    }
  })

  it('the branch check reads the JSX, at any depth and indentation', () => {
    const ok = [
      'return (<div>{!boxed && open && (\n<ol>{xs.map((x) => <Exchange x={x} />)}</ol>)}</div>)',
      'return (<div>{replyCard && !boxed && first && <ThreadYouAsked a={1} />}</div>)',
      'return (<div>{boxed ? (<ThreadCardBoxes t={t} />) : replyCard && (a || b) ? (<ThreadReplyBody t={t} />) : null}</div>)',
      'return <X detail={boxed && card\n ? <ThreadCardBoxes t={t} />\n : card ? <ThreadReplyBody t={t} /> : undefined} />',
    ]
    const bad = [
      'const boxed = 1; return (<div>{open && <Exchange x={x} />}</div>)',
      'return (<div>{boxed ? <ThreadReplyBody t={t} /> : null}</div>)',
      'return (<div>{!boxed && a}{b && <ThreadReplyBody t={t} />}</div>)',
    ]
    const at = (s: string) => s.search(MOUNT_ONE)
    for (const s of ok) expect(behindSwitch(s, at(s)), s).toBe(true)
    for (const s of bad) expect(behindSwitch(s, at(s)), s).toBe(false)
  })

  it('the box component is the one body of every surface that draws a thread card', () => {
    // The components of the card kinds, and every file that mounts one: the surfaces, read from the source.
    const cardParts = CARD_KINDS.flatMap((f) => [...sources.get(f)!.matchAll(/export function (\w+)/g)].map((m) => m[1]))
    const surfaces = files.filter((f) => !CARD_KINDS.includes(f) && cardParts.some((c) => new RegExp(`<${c}\\b`).test(sources.get(f)!)))
    expect(surfaces.length, 'the surfaces are found').toBeGreaterThan(0)
    for (const f of surfaces) {
      // A surface draws a card only through a card kind's component, never an old part of its own (first test).
      expect(mounters, `${f} draws a card's old rows itself`).not.toContain(f)
    }
    expect(sources.get(`${ORG}/OrgThreads.tsx`)).toMatch(/<PoppedThreadCard\b[\s\S]*<ThreadCard\b/)
    // One component, never a second copy of it.
    const owners = files.filter((f) => /export function ThreadCardBoxes\b/.test(read(f)))
    expect(owners).toEqual([`${ORG}/thread-card-boxes.tsx`])
  })
})
