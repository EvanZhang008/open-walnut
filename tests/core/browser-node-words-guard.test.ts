/**
 * In a browser spec the node's words are written from the node's session (thread-reply-card-helpers.ts nodeSays).
 *
 * A PATCH of a thread's `reply` that names no session is the person's own words (threads-model.ts `reply_by: human`), and
 * since 2026-12-24 (1635c3c5bb, thread-view.ts summaryUnread) those are never his to read: the card is in no open list, has
 * no dot and no Acknowledge. Eight specs that filled their lists that way read empty ones that day ("expected 12 cards,
 * got 0"), each a different red. Write them with nodeSays, or name the session as the call's own caller.
 *
 * The scan (every .ts under tests/e2e/browser, read as syntax): a PATCH call whose URL ends in one thread, or a node's opening
 * of one (`/threads/open`: words it opens with no session stay his when the session writes them again), whose data holds `reply`, with no `headers` and no argument after the data (a helper's session); and the same through a function of
 * the file that only passes the data on. A place that means his own words is in HIS_OWN, with why.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript'

const DIR = path.resolve(__dirname, '../e2e/browser')

/** Places that name no session on purpose: the file, a part of the call that names it, and why. */
const HIS_OWN: ReadonlyArray<{ file: string; has: string; why: string }> = [
  { file: 'top-thread-one-ask.spec.ts', has: "{ reply: '' }", why: 'his own write takes the summary off a card, the one write that may leave it answered with no summary' },
  { file: 'reply-turn-threads.spec.ts', has: 'title: PLAN', why: 'a thread to merge into that no turn of the session wrote: named as its caller, the reply on screen would list it' },
]
/** The node's words still written with no session, in a file another change is moving to nodeSays: it may only shrink. */
const MOVING: ReadonlyArray<{ file: string; has: string }> = [
  { file: 'org-threads.spec.ts', has: 'Mail page: keep the old list or the new one?' },
  { file: 'org-threads.spec.ts', has: 'Tablet next' },
  { file: 'org-threads.spec.ts', has: 'Phone checked: same cards' },
  { file: 'org-threads.spec.ts', has: 'Pick: cards or a list?' },
]

/** A node opening a thread: the reply it opens with is its first words there. */
const OPENS = /\/threads\/open['"`]$/
const ONE_THREAD = /\/threads\/(?:\$\{[^}]+\}|th-[\w-]+)['"`]$/

interface Site { line: number; text: string }

/** The calls in `src` that write a thread's `reply` and name no session. */
export function wordsWithNoSession(src: string): Site[] {
  const sf = ts.createSourceFile('x.ts', src, ts.ScriptTarget.Latest, true)
  const calls: ts.CallExpression[] = []
  /** What a name stands for: its declaration's value, or the list a for-of reads it from. */
  const valueOf = new Map<string, ts.Expression[]>()
  const note = (name: ts.Node, value: ts.Expression | undefined) => { if (value && ts.isIdentifier(name)) valueOf.set(name.text, [...(valueOf.get(name.text) ?? []), value]) }
  const walk = (n: ts.Node): void => {
    if (ts.isCallExpression(n)) calls.push(n)
    if (ts.isVariableDeclaration(n)) note(n.name, n.initializer)
    if (ts.isForOfStatement(n) && ts.isVariableDeclarationList(n.initializer)) note(n.initializer.declarations[0]!.name, n.expression)
    ts.forEachChild(n, walk)
  }
  walk(sf)

  const propOf = (n: ts.Expression | undefined, name: string): ts.ObjectLiteralElementLike | undefined =>
    n && ts.isObjectLiteralExpression(n) ? n.properties.find((p) => p.name?.getText(sf).replace(/['"]/g, '') === name) : undefined
  /** `n`, or what its name stands for, holds an object with a `reply`. */
  const holdsReply = (n: ts.Node, seen = new Set<string>()): boolean => {
    if (ts.isIdentifier(n)) { if (seen.has(n.text)) return false; seen.add(n.text); return (valueOf.get(n.text) ?? []).some((v) => holdsReply(v, seen)) }
    if (ts.isObjectLiteralExpression(n)) return n.properties.some((p) => p.name?.getText(sf) === 'reply' || (ts.isSpreadAssignment(p) && holdsReply(p.expression, seen)))
    if (ts.isFunctionLike(n) || ts.isCallExpression(n)) return false
    return ts.forEachChild(n, (c) => holdsReply(c, seen) || undefined) ?? false
  }
  /** A URL with the names it starts from written out: `${url}/${id}`, or `${url()}/${id}`, where `url` is a node's threads. */
  const whole = (a: ts.Expression): string[] => {
    const text = a.getText(sf)
    const head = /^`\$\{(\w+)(?:\(\))?\}/.exec(text)
    return [text, ...(head ? (valueOf.get(head[1]!) ?? []).map((v) => `${v.getText(sf).slice(0, -1)}${text.slice(head[0].length)}`) : [])]
  }
  const isAt = (a: ts.Expression, at: RegExp): boolean => (ts.isIdentifier(a) ? valueOf.get(a.text) ?? [] : [a]).some((v) => whole(v).some((u) => at.test(u)))
  const says = (a: ts.Expression, word: string): boolean => ts.isStringLiteral(a) && a.text.toLowerCase() === word
  const isPatch = (c: ts.CallExpression): boolean => (ts.isPropertyAccessExpression(c.expression) ? c.expression.name.text : c.expression.getText(sf)) === 'patch'
    || c.arguments.some((a) => says(a, 'patch') || /^method:\s*'PATCH'$/.test(propOf(a, 'method')?.getText(sf) ?? ''))
  /** The function a node stands in, by the name it is called by, with its parameters. */
  const around = (n: ts.Node): { name: string; params: string[] } | null => {
    for (let p = n.parent; p; p = p.parent) {
      if (!ts.isFunctionLike(p)) continue
      const named = ts.isFunctionDeclaration(p) ? p.name : ts.isVariableDeclaration(p.parent) ? p.parent.name : undefined
      return named && ts.isIdentifier(named) ? { name: named.text, params: p.parameters.map((x) => x.name.getText(sf)) } : null
    }
    return null
  }
  const siteOf = (c: ts.CallExpression): Site => ({ line: sf.getLineAndCharacterOfPosition(c.getStart(sf)).line + 1, text: c.getText(sf) })

  const out: Site[] = []
  for (const c of calls) {
    const opened = c.arguments.findIndex((a) => isAt(a, OPENS))
    const at = opened >= 0 ? opened : isPatch(c) ? c.arguments.findIndex((a) => isAt(a, ONE_THREAD)) : -1
    if (at < 0) continue
    const rest = c.arguments[at + 1]
    if (!rest) continue
    // `{ data, headers }` as the request takes it, or a helper's data with the caller after it.
    const inOptions = propOf(rest, 'data')
    const data = inOptions ? (ts.isPropertyAssignment(inOptions) ? inOptions.initializer : (inOptions as ts.ShorthandPropertyAssignment).name) : rest
    const session = propOf(rest, 'headers') ?? c.arguments[at + 2]
    if (!session && holdsReply(data)) { out.push(siteOf(c)); continue }
    // It passes its caller's data on: the words are at each call of the function it stands in.
    const fn = around(c)
    const dataAt = fn && ts.isIdentifier(data) ? fn.params.indexOf(data.text) : -1
    if (!fn || dataAt < 0) continue
    const sessionAt = session ? fn.params.findIndex((p) => new RegExp(`\\b${p}\\b`).test(session.getText(sf))) : -1
    if (session && sessionAt < 0) continue
    for (const by of calls) {
      if (by.expression.getText(sf) !== fn.name || !by.arguments[dataAt] || !holdsReply(by.arguments[dataAt]!)) continue
      if (sessionAt < 0 || !by.arguments[sessionAt]) out.push(siteOf(by))
    }
  }
  return out
}

describe('a browser spec writes the node\'s words from its session', () => {
  it('reads the shapes', () => {
    const lines = (src: string) => wordsWithNoSession(src).map((s) => s.line)
    const url = '`/api/v1/tasks/${lead}/threads/${id}`'
    // The request itself, its data written there, short, spread or by name; a fixed thread; a URL by name.
    expect(lines(`await request.patch(${url}, { data: { title: 'Bed', reply: 'Dug.' } })`)).toEqual([1])
    expect(lines(`await request.patch(${url}, { data: { reply, state } })`)).toEqual([1])
    expect(lines(`const words = { reply: 'Dug.' }\nawait request.patch(${url}, { data: { ...words, state: 'answered' } })`)).toEqual([2])
    expect(lines("await request.patch(`/api/v1/tasks/${lead}/threads/th-0001`, { data: { reply: 'Dug.' } })")).toEqual([1])
    expect(lines(`const at = ${url}\nawait request.patch(at, { data: { reply: 'Dug.' } })`)).toEqual([2])
    const from = 'const url = `/api/v1/tasks/${lead}/threads`\n'
    expect(lines(`${from}await request.patch(\`\${url}/\${thread.id}\`, { data: { reply: 'Dug.' } })\nawait request.patch(\`\${url}/\${thread.id}\`, { data: { close: 'acked' } })`)).toEqual([2])
    // The node's threads by a function (thread-sent-draft and thread-leaves-at-once, main CI 2026-12-24).
    expect(lines('const url = () => `/api/v1/tasks/${lead}/threads`\nawait call(request, \'patch\', `${url()}/${thread.id}`, { reply: \'Dug.\' })\nawait call(request, \'patch\', `${url()}/${thread.id}`, { reply: \'Dug.\' }, sid)')).toEqual([2])
    expect(lines(`await request.fetch(${url}, { method: 'PATCH', data: { reply: 'Dug.' } })`)).toEqual([1])
    // A node's opening with its reply, spread in on a condition too.
    const open = '`/api/v1/tasks/${lead}/threads/open`'
    expect(lines(`await post(request, ${open}, { title, state: 'answered', reply: 'Dug.' })`)).toEqual([1])
    expect(lines(`await request.post(${open}, { data: { title, ...(done ? { reply: words } : {}) } })`)).toEqual([1])
    expect(lines(`await post(request, ${open}, { title, reply: 'Dug.' }, sid)\nawait post(request, ${open}, { title, text: 'Dig it?', state: 'needs' })`)).toEqual([])
    // A helper that takes the method, and one that only passes the data on (with its caller, when it is given one).
    expect(lines(`await send(request, 'patch', ${url}, { reply: 'Dug.' })`)).toEqual([1])
    const passes = `const say = async (id: string, data: unknown) => { await request.patch(${url}, { data }) }\n`
    expect(lines(`${passes}await say('a', { reply: 'Dug.' })\nawait say('a', { close: 'acked' })`)).toEqual([2])
    const withCaller = `async function say(id: string, data: unknown, headers = {}) { await request.patch(${url}, { data, headers }) }\n`
    expect(lines(`${withCaller}await say('a', { reply: 'Dug.' })\nawait say('a', { reply: 'Dug.' }, asNode)`)).toEqual([2])

    // Named: its headers, a helper's caller, a function that always names it. Not the node's words: no reply, his message, a read.
    expect(lines(`await request.patch(${url}, { data: { reply: 'Dug.' }, headers: { 'x-walnut-caller-sid': sid } })`)).toEqual([])
    expect(lines(`await send(request, 'patch', ${url}, { reply: 'Dug.' }, sid)`)).toEqual([])
    expect(lines(`const say = async (id: string, data: unknown) => { await request.patch(${url}, { data, headers: asNode }) }\nawait say('a', { reply: 'Dug.' })`)).toEqual([])
    expect(lines(`await request.patch(${url}, { data: { close: 'acked' } })`)).toEqual([])
    expect(lines("await request.post(`/api/v1/tasks/${lead}/threads`, { data: { text: 'Is the bed dug?', reply: 'x' } })")).toEqual([])
    expect(lines("await request.patch(`/api/tasks/${lead}`, { data: { reply: 'x' } })")).toEqual([])
  })

  it('no spec or helper writes a reply with no session, but for his own words', () => {
    const found = fs.readdirSync(DIR, { recursive: true }).map(String).filter((f) => f.endsWith('.ts')).sort().flatMap((file) => {
      const src = fs.readFileSync(path.join(DIR, file), 'utf8')
      return src.includes('/threads/') ? wordsWithNoSession(src).map((s) => ({ file, ...s })) : []
    })
    const isAt = (s: { file: string; text: string }) => (x: { file: string; has: string }) => x.file === s.file && s.text.includes(x.has)
    const loose = found.filter((s) => ![...HIS_OWN, ...MOVING].some(isAt(s))).map((s) => `${s.file}:${s.line} ${s.text.replace(/\s+/g, ' ').slice(0, 160)}`)
    expect(loose, 'write the node\'s words with nodeSays or nodeOpens (thread-reply-card-helpers.ts), or say in HIS_OWN why they are his').toEqual([])
    const gone = [...HIS_OWN, ...MOVING].filter((x) => found.filter((s) => isAt(s)(x)).length !== 1).map((x) => `${x.file}: ${x.has}`)
    expect(gone, 'each place in HIS_OWN and MOVING names one call that is there: drop the row of one that is gone').toEqual([])
  })
})
