/**
 * A browser spec that adds to or rewrites the server's Threads answer (threads-whole-answer.ts
 * fetchWholeThreads, inside a page route) reads every time it puts on a thread once, outside the
 * route: a time taken anew in each answer moves on with every fetch, and a later time on a thread is
 * news on it (ack-stay.ts readBase reads createdAt, needsAt, closed.at and its messages' times). News
 * ends the grey of a card he pressed, so any refetch that came after his press made the card live
 * again. 2026-12-18: thread-clear-all-top-new.spec.ts built its popped-up thread inside the route, and
 * in about 1 run in 6 a refetch after his x ended the old card's grey before the Clear all; the
 * product was right (the server never moves a thread's times without news).
 *
 * The scan: in tests/e2e/browser, each `.route(` handler that calls `fetchWholeThreads(`, read from
 * its start to the first `route.fulfill(` after that call (what it answers a GET with), holds no
 * clock call: `at(`, `iso(`, `ago(`, `new Date(` or `Date.now()`. A write it answers later (a POST
 * filed once and kept) is past that point and not read. Read the time once outside the route, or
 * once per thread in a helper outside it (thread-ask-row.spec.ts closeInList).
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const REPO = path.resolve(__dirname, '../..')
const DIR = path.join(REPO, 'tests/e2e/browser')

/** Quoted strings blanked (template literals kept: a time can be read inside `${...}`). */
const stripStrings = (code: string): string => code.replace(/'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"/g, "''")

/** Each `.route(` call's arguments in `src`, matched to its closing paren, with the line it starts on. */
function routeCalls(src: string): Array<{ line: number; body: string }> {
  const out: Array<{ line: number; body: string }> = []
  const re = /\.route\(/g
  for (let m = re.exec(src); m; m = re.exec(src)) {
    let depth = 1
    let i = m.index + m[0].length
    const start = i
    for (; i < src.length && depth > 0; i++) {
      if (src[i] === '(') depth++
      else if (src[i] === ')') depth--
    }
    out.push({ line: src.slice(0, m.index).split('\n').length, body: src.slice(start, i - 1) })
  }
  return out
}

const CLOCK = /(?<![\w$.])(?:at|iso|ago)\(|new Date\(|Date\.now\(\)/g

/** The clock calls a route that answers with the server's Threads reads before its answer, as `file:line call`. */
function answerTimes(file: string, src: string): string[] {
  const hits: string[] = []
  for (const { line, body } of routeCalls(stripStrings(src))) {
    const fetched = body.indexOf('fetchWholeThreads(')
    if (fetched < 0) continue
    const answered = body.indexOf('route.fulfill(', fetched)
    const read = body.slice(0, answered < 0 ? body.length : answered)
    for (const call of new Set(read.match(CLOCK) ?? [])) hits.push(`${file}:${line} ${call}`)
  }
  return hits
}

describe('a route that answers with the server\'s Threads reads its threads\' times once', () => {
  it('no route in tests/e2e/browser takes a time anew for each answer', () => {
    const hits = fs.readdirSync(DIR).filter((f) => f.endsWith('.ts')).flatMap((f) => answerTimes(`tests/e2e/browser/${f}`, fs.readFileSync(path.join(DIR, f), 'utf8')))
    expect(hits, 'read the time once, outside the route (see this file\'s head)').toEqual([])
  })

  it('the scan finds a thread built with its times inside the route, and passes one built outside it or a write filed after the answer', () => {
    const inside = "await page.route('**/threads*', async (route) => {\n  const res = await fetchWholeThreads(route)\n  const popped = { id: 'th-1', needsAt: at(2) }\n  return route.fulfill({ response: res, json: { threads: [popped] } })\n})"
    const closed = "await page.route(/threads/, async (route) => {\n  const res = await fetchWholeThreads(route)\n  for (const t of body.threads) t.closed = { at: new Date().toISOString() }\n  await route.fulfill({ response: res, json: body })\n})"
    const outside = "const popped = { id: 'th-1', needsAt: at(2) }\nawait page.route('**/threads*', async (route) => {\n  const res = await fetchWholeThreads(route)\n  return route.fulfill({ response: res, json: { threads: [popped] } })\n})"
    const write = "await page.route('**/threads**', async (route) => {\n  if (get) { const res = await fetchWholeThreads(route); return route.fulfill({ response: res, json: body }) }\n  const message = { at: new Date().toISOString() }\n  return route.fulfill({ json: { message } })\n})"
    expect(answerTimes('inside.ts', inside)).toEqual(['inside.ts:1 at('])
    expect(answerTimes('closed.ts', closed)).toEqual(['closed.ts:1 new Date('])
    expect(answerTimes('outside.ts', outside)).toEqual([])
    expect(answerTimes('write.ts', write)).toEqual([])
  })
})
