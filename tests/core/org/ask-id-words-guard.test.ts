/**
 * Every writer of a card's decision id says how it decides (src/core/org/ask-id-words.ts
 * ASK_ID_WRITERS). 2026-12-15: a card line given another question's decision id because their words
 * looked alike (thread-report-ask.ts cardDecisionId) made a merge read two decisions as one, and one
 * was gone. An id given by likeness carries a mark (`askIdByWords`) the merge reads as no match.
 *
 * Read from the source: every write of `askId`, `askIdByWords` or `askOwner` as an object key or an
 * assignment, and every call of markThreadDecision or withAskId, in src/. Each sits in a function
 * the registry lists (a card's writer, with how it decides) or that NOT_CARD lists (a reply record,
 * a log line: no card's id). A writer added later with no row fails; a row of `words` whose function
 * never sets the mark fails; a write of the mark outside a listed writer fails; a row that names
 * no writer any more fails. The scanner is shown failing on planted writers below.
 */
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { ASK_ID_WRITERS } from '../../../src/core/org/ask-id-words.js'

const SRC = path.resolve(new URL('.', import.meta.url).pathname, '../../../src')

/** Places that write an `askId` of something that is no card: each with why. */
const NOT_CARD: Readonly<Record<string, string>> = {
  'web/routes/org-threads-v1.ts#post /tasks/:id/threads': 'his reply names the ask his card showed (ThreadReply answers)',
  'core/sessions/turn-end-ask.ts#admitTurnEndAsk': 'a log line',
  'core/sessions/ask-answer.ts#decisionOfAsk': 'an answer to a task\'s ask names it',
  'thread-requests-replies.ts#askOf': 'a request\'s reply event names the ask it shows',
  'thread-requests.ts#derivedOf': 'a request\'s reply view names the ask it shows',
  'reflection/inputs.ts#threadsFromRecords': 'the reflection\'s read of a card, never written back',
  'thread-requests-write.ts#openAsks': 'a request\'s open ask names the card\'s id',
  'thread-requests-write.ts#numberRequests': 'a reaction names the ask it answers',
  'core/approvals/led-state.ts#journalLedAskState': 'an approval\'s journal row',
}

/** Words that decide by likeness: a function using one of them and writing an id is judged here. */
const LIKENESS = /\b(sameOwnDecision|sameTaskDecision|sameAsThread|needsThreadOf|sameDecisionWords|sameAskText|oneDecision|sameThreadDecision)\(/
const WRITE = /[{,(]\s*(askId|askIdByWords|askOwner)\s*:(?!\s*(string|ThreadAskOwner)\b)|\.(askId|askIdByWords|askOwner)\s*=(?!=)|\b(markThreadDecision|withAskId)\(/
const DECL = /^(?:export\s+)?(?:default\s+)?(?:async\s+)?function\*?\s+(\w+)|^(?:export\s+)?(?:const|let)\s+(\w+)|^\w+\.(get|post|put|patch|delete)\(\s*'([^']+)'/

export interface Site { key: string; line: number; text: string; body: string }

/** The writes of a card's decision id in one file's source, each with its enclosing declaration. Pure. */
export function writersIn(rel: string, source: string): Site[] {
  const lines = source.split('\n')
  const out: Site[] = []
  let decl = '<top>'
  let start = 0
  const starts: Array<{ name: string; at: number }> = []
  lines.forEach((l, i) => {
    const d = DECL.exec(l)
    if (d) { decl = d[1] ?? d[2] ?? `${d[3]} ${d[4]}`; start = i; starts.push({ name: decl, at: i }) }
    const code = l.trim()
    if (code.startsWith('*') || code.startsWith('//') || code.startsWith('/*')) return
    // The registry's own module and the declarations of these functions are no writes.
    if (!WRITE.test(l) || /^(export\s+)?(async\s+)?function\s+(markThreadDecision|withAskId)\(/.test(code)) return
    out.push({ key: `${rel}#${decl}`, line: i + 1, text: code.slice(0, 140), body: String(start) })
  })
  // Each site's body: its declaration's lines, to the next top-level declaration.
  return out.map((s) => {
    const from = Number(s.body)
    const next = starts.find((x) => x.at > from)?.at ?? lines.length
    return { ...s, body: lines.slice(from, next).join('\n') }
  })
}

/** What is wrong with these sites against the registry. Pure. */
export function problems(sites: readonly Site[], registry: typeof ASK_ID_WRITERS, notCard: Readonly<Record<string, string>>): string[] {
  const out: string[] = []
  for (const s of sites) {
    const row = registry[s.key]
    if (!row) {
      if (notCard[s.key]) {
        if (/askIdByWords|markThreadDecision\(|withAskId\(/.test(s.text)) out.push(`${s.key}:${s.line} is listed as no card's id but writes a card's: ${s.text}`)
        continue
      }
      out.push(`${s.key}:${s.line} writes a card's decision id and is not in ASK_ID_WRITERS (src/core/org/ask-id-words.ts): say how it decides, and set the mark when by words: ${s.text}`)
      continue
    }
    if (row.how === 'words' && !/'words'|askIdByWords/.test(s.body)) out.push(`${s.key} gives an id by words and never sets the mark: ${s.text}`)
    // A call that names how in a function deciding by likeness never says certain by itself.
    if (/markThreadDecision\(|withAskId\(/.test(s.text) && /'certain'/.test(s.text) && LIKENESS.test(s.body)) out.push(`${s.key}:${s.line} decides by likeness and stores the id as certain: ${s.text}`)
  }
  const found = new Set(sites.map((s) => s.key))
  for (const k of Object.keys(registry)) if (!found.has(k)) out.push(`ASK_ID_WRITERS lists ${k}, which writes no card's decision id now`)
  for (const k of Object.keys(notCard)) if (!found.has(k)) out.push(`NOT_CARD lists ${k}, which writes no askId now`)
  return out
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name)
    return e.isDirectory() ? sourceFiles(p) : /\.tsx?$/.test(e.name) && !/\.d\.ts$/.test(e.name) ? [p] : []
  })
}
const relOf = (p: string) => path.relative(path.join(SRC, 'core/org'), p).startsWith('..') ? path.relative(SRC, p) : path.relative(path.join(SRC, 'core/org'), p)

describe('every writer of a card\'s decision id, read from the source', () => {
  const sites = sourceFiles(SRC).filter((p) => !p.endsWith(path.join('core', 'org', 'ask-id-words.ts'))).flatMap((p) => writersIn(relOf(p), readFileSync(p, 'utf8')))

  it('finds the writers it knows', () => {
    expect(sites.length).toBeGreaterThan(10)
    expect(sites.some((s) => s.key === 'thread-report-ask.ts#askNowOnThread')).toBe(true)
  })

  it('each is listed with how it decides, and one by words sets the mark', () => {
    expect(problems(sites, ASK_ID_WRITERS, NOT_CARD)).toEqual([])
  })
})

describe('the scanner, on planted writers', () => {
  const planted = (body: string) => writersIn('planted.ts', `import x from 'y'\n\nexport function plantedGive(t, other) {\n${body}\n}\n`)

  it('a new writer giving another card\'s id by likeness, with no row, fails', () => {
    const sites = planted("  if (sameOwnDecision(a, b)) return { ...t, askId: other.askId };")
    expect(sites.map((s) => s.key)).toEqual(['planted.ts#plantedGive'])
    expect(problems(sites, ASK_ID_WRITERS, NOT_CARD).join('\n')).toMatch(/planted\.ts#plantedGive:\d+ writes a card's decision id and is not in ASK_ID_WRITERS/)
  })

  it('a row of words whose function never sets the mark fails', () => {
    const sites = planted("  if (sameOwnDecision(a, b)) return { ...t, askId: other.askId };")
    const registry = { ...ASK_ID_WRITERS, 'planted.ts#plantedGive': { how: 'words' as const, why: 'planted' } }
    expect(problems(sites, registry, NOT_CARD).join('\n')).toMatch(/planted\.ts#plantedGive gives an id by words and never sets the mark/)
  })

  it('a call deciding by likeness that stores the id as certain fails, and the same call with words passes', () => {
    const registry = { ...ASK_ID_WRITERS, 'planted.ts#plantedGive': { how: 'carries' as const, why: 'planted' } }
    const bad = planted("  if (needsThreadOf(threads, ask)) await markThreadDecision(task, t.id, id, 'certain');")
    expect(problems(bad, registry, NOT_CARD).join('\n')).toMatch(/decides by likeness and stores the id as certain/)
    const good = planted("  if (needsThreadOf(threads, ask)) await markThreadDecision(task, t.id, id, 'words');")
    expect(problems(good, registry, NOT_CARD).filter((p) => p.includes('planted'))).toEqual([])
  })
})
