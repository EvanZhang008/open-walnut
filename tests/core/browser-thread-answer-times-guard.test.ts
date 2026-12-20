/**
 * A browser spec that adds to or rewrites the server's Threads answer (threads-whole-answer.ts
 * fetchWholeThreads, inside a page route) reads every time it puts on a thread once, outside the
 * route: a time taken anew in each answer moves on with every fetch, and a later time on a thread is
 * news on it (ack-stay.ts readBase reads createdAt, needsAt, closed.at and its messages' times). News
 * ends the grey of a card he pressed, so any refetch that came after his press made the card live
 * again. 2026-12-18: a spec (since removed with the request view) built its popped-up thread inside the route, and
 * in about 1 run in 6 a refetch after his x ended the old card's grey before the Clear all; the
 * product was right (the server never moves a thread's times without news).
 *
 * The scan: in tests/e2e/browser, each `.route(` handler (written inline, or a function of the file it
 * names) that calls `fetchWholeThreads(`, read from its start to the first fulfill on its own
 * parameter after that call (what it answers a GET with), holds no clock call outside a comment:
 * `at(`, `iso(`, `ago(`, `new Date(` or `Date.now()`. A write it answers later (a POST filed once
 * and kept) is past that point and not read. Read the time once outside the route, or
 * once per thread in a helper outside it (thread-ask-row.spec.ts closeInList).
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const REPO = path.resolve(__dirname, '../..')
const DIR = path.join(REPO, 'tests/e2e/browser')

/**
 * Comments blanked (a clock call in words is no call) and quoted strings too, read left to right so a
 * `//` or `/*` inside a string is no comment. Template literals are kept whole: a time can be read
 * inside `${...}`.
 */
const stripCode = (code: string): string => code.replace(
  /(`(?:[^`\\]|\\.)*`)|'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"|\/\*[\s\S]*?\*\/|\/\/[^\n]*/g,
  // A comment keeps its line breaks, so a hit's line is the file's.
  (m, template: string | undefined) => (template ? template : m.startsWith('/') ? m.replace(/[^\n]/g, '') : "''"),
)

/** The index just past the bracket that closes the one opened at `open` (`(` or `{`). */
function closeOf(src: string, open: number): number {
  const [o, c] = src[open] === '{' ? ['{', '}'] : ['(', ')']
  let depth = 0
  for (let i = open; i < src.length; i++) {
    if (src[i] === o) depth++
    else if (src[i] === c && --depth === 0) return i + 1
  }
  return src.length
}

/** Each `.route(` call's arguments in `src`, with the line it starts on. */
function routeCalls(src: string): Array<{ line: number; args: string }> {
  const out: Array<{ line: number; args: string }> = []
  for (const m of src.matchAll(/\.route\(/g)) {
    const open = m.index! + m[0].length - 1
    out.push({ line: src.slice(0, m.index).split('\n').length, args: src.slice(open + 1, closeOf(src, open) - 1) })
  }
  return out
}

/** The last argument of a call's `args` (split at commas outside brackets). */
function lastArg(args: string): string {
  let depth = 0
  let start = 0
  for (let i = 0; i < args.length; i++) {
    const ch = args[i]!
    if ('([{'.includes(ch)) depth++
    else if (')]}'.includes(ch)) depth--
    else if (ch === ',' && depth === 0 && args.slice(i + 1).trim()) start = i + 1
  }
  return args.slice(start).trim()
}

/** A function's first parameter's name and its text from its parameters on, `fn` starting at them (or at `async`). */
function handler(fn: string): { param: string; text: string } | null {
  const at = fn.replace(/^async\s+/, '')
  const bare = /^([A-Za-z_$][\w$]*)\s*=>/.exec(at)
  if (bare) return { param: bare[1]!, text: at }
  if (!at.startsWith('(')) return null
  const param = /^\(\s*([A-Za-z_$][\w$]*)/.exec(at)?.[1]
  return param ? { param, text: at } : null
}

/** The handler a `.route(` call passes: written inline, or a function of the file it names. */
function handlerOf(src: string, args: string): { param: string; text: string } | null {
  const h = lastArg(args)
  if (!/^[A-Za-z_$][\w$]*$/.test(h)) return handler(h.replace(/^function\s*[\w$]*\s*/, ''))
  // A named function: `function name(route) {...}` or `const name = async (route) => {...}`.
  const def = new RegExp(`(?:async\\s+)?function\\s+${h}\\s*(?=\\()|(?:const|let|var)\\s+${h}\\s*(?::[^=]+)?=\\s*`).exec(src)
  if (!def) return null
  const from = def.index + def[0].length
  const rest = src.slice(from)
  const params = rest.replace(/^async\s+/, '')
  const skip = rest.length - params.length
  const paramsEnd = params.startsWith('(') ? closeOf(params, 0) : params.indexOf('=>')
  const body = params.indexOf('{', paramsEnd)
  const end = body < 0 ? params.length : closeOf(params, body)
  return handler(rest.slice(0, skip + end))
}

const CLOCK = /(?<![\w$.])(?:at|iso|ago)\(|new Date\(|Date\.now\(\)/g

/** The clock calls a route that answers with the server's Threads reads before its answer, as `file:line call`. */
function answerTimes(file: string, src: string): string[] {
  const code = stripCode(src)
  const hits: string[] = []
  for (const { line, args } of routeCalls(code)) {
    const h = handlerOf(code, args)
    if (!h) continue
    const fetched = h.text.indexOf('fetchWholeThreads(')
    if (fetched < 0) continue
    // Its answer to the GET: the first fulfill on its own parameter after the fetch.
    const answered = h.text.indexOf(`${h.param}.fulfill(`, fetched)
    const read = h.text.slice(0, answered < 0 ? h.text.length : answered)
    for (const call of new Set(read.match(CLOCK) ?? [])) hits.push(`${file}:${line} ${call}`)
  }
  return hits
}

describe('a route that answers with the server\'s Threads reads its threads\' times once', () => {
  it('no route in tests/e2e/browser takes a time anew for each answer', () => {
    const hits = fs.readdirSync(DIR).filter((f) => f.endsWith('.ts')).flatMap((f) => answerTimes(`tests/e2e/browser/${f}`, fs.readFileSync(path.join(DIR, f), 'utf8')))
    expect(hits, 'read the time once, outside the route (see this file\'s head)').toEqual([])
  })

  // Each kind of handler the scan reads, a route that takes its time anew (found) and one that does not (passed).
  const routed = (handler: string, more = '') => `${more}\nawait page.route('**/threads*', ${handler})\n`
  it.each([
    ['inline, its time in the thread', routed("async (route) => {\n  const res = await fetchWholeThreads(route)\n  const popped = { id: 'th-1', needsAt: at(2) }\n  return route.fulfill({ response: res, json: { threads: [popped] } })\n}"), ['at(']],
    ['inline, a close stamped in each answer', routed("async (route) => {\n  const res = await fetchWholeThreads(route)\n  for (const t of body.threads) t.closed = { at: new Date().toISOString() }\n  await route.fulfill({ response: res, json: body })\n}"), ['new Date(']],
    ['inline, its thread built once outside', routed("async (route) => {\n  const res = await fetchWholeThreads(route)\n  return route.fulfill({ response: res, json: { threads: [popped] } })\n}", "const popped = { id: 'th-1', needsAt: at(2) }"), []],
    ['inline, a write filed after its answer', routed("async (route) => {\n  if (get) { const res = await fetchWholeThreads(route); return route.fulfill({ response: res, json: body }) }\n  const message = { at: new Date().toISOString() }\n  return route.fulfill({ json: { message } })\n}"), []],
    ['its parameter named otherwise, its time in the thread', routed("async (r) => {\n  const res = await fetchWholeThreads(r)\n  const popped = { needsAt: at(2) }\n  return r.fulfill({ response: res, json: { threads: [popped] } })\n}"), ['at(']],
    ['its parameter named otherwise, a write filed after its answer', routed("async (r) => {\n  if (get) { const res = await fetchWholeThreads(r); return r.fulfill({ response: res, json: body }) }\n  return r.fulfill({ json: { message: { at: new Date().toISOString() } } })\n}"), []],
    ['a named function, its time in the thread', routed('serve', "async function serve(route: Route) {\n  const res = await fetchWholeThreads(route)\n  const popped = { needsAt: at(2) }\n  return route.fulfill({ response: res, json: { threads: [popped] } })\n}"), ['at(']],
    ['a named arrow function, its time in the thread', routed('serve', "const serve = async (q: Route) => {\n  const res = await fetchWholeThreads(q)\n  const popped = { needsAt: iso(2) }\n  return q.fulfill({ response: res, json: { threads: [popped] } })\n}"), ['iso(']],
    ['a named function, its thread built once outside', routed('serve', "const popped = { needsAt: at(2) }\nasync function serve(route: Route) {\n  const res = await fetchWholeThreads(route)\n  return route.fulfill({ response: res, json: { threads: [popped] } })\n}"), []],
    ['a clock call in a comment only', routed("async (route) => {\n  const res = await fetchWholeThreads(route)\n  // its needsAt is at(2), read once outside\n  /* never Date.now() here */\n  return route.fulfill({ response: res, json: { threads: [popped] } })\n}"), []],
    ['a clock call beside a comment that names one', routed("async (route) => {\n  const res = await fetchWholeThreads(route)\n  // at(2)\n  const popped = { needsAt: at(2) }\n  return route.fulfill({ response: res, json: { threads: [popped] } })\n}"), ['at(']],
    ['a URL or a glob in a string is no comment', routed("async (route) => {\n  const res = await fetchWholeThreads(route)\n  const popped = { url: 'https://garden.example/**/*', needsAt: at(2) }\n  return route.fulfill({ response: res, json: { threads: [popped] } })\n}"), ['at(']],
    ['a URL in the route is no comment', "await page.route('https://garden.example/**', async (route) => {\n  const res = await fetchWholeThreads(route)\n  const popped = { needsAt: at(2) }\n  return route.fulfill({ response: res, json: { threads: [popped] } })\n})", ['at(']],
  ] as const)('%s', (_name, src, calls) => {
    expect(answerTimes('x.ts', src).map((h) => h.slice(h.indexOf(' ') + 1))).toEqual(calls)
  })
})
