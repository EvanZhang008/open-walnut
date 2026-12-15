/**
 * Guard: a browser spec waits only for the hidden-parts test ids and classes the app still draws.
 *
 * 2026-12-15: the hidden-parts drawing (experiment chat_hidden_parts) moved every line of Walnut's own
 * in a reply into ONE closed line at its end (hidden-card-lines.tsx ReplyOwnLines). The land ran two
 * browser specs; tests/e2e/browser/chat-late-growth.spec.ts still waited for card lines drawn as marks
 * and was found red days later, in a browser. A spec left on an id or class of this family that the
 * drawing no longer renders fails here, in the fast tier.
 *
 * The family, read from the source: test ids starting `hidden-` and `msg-filed-thread`, and classes
 * starting `chat-hidden-`. What the app renders is every literal test id (`data-testid="..."`,
 * `testId="..."`, `testId: '...'`) and every `chat-hidden-` class name in web/src. What a spec waits
 * for is every literal id it reads (`getByTestId('...')`, `[data-testid="..."]`) and every
 * `.chat-hidden-` selector, in every spec and helper under tests/e2e/browser. An id the spec builds at
 * run time is not read; a spec that waits for an id still drawn somewhere else is not caught.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = path.resolve(import.meta.dirname, '../..')
const WEB = path.join(ROOT, 'web/src')
const BROWSER = path.join(ROOT, 'tests/e2e/browser')

const FAMILY_ID = /^(?:hidden-|msg-filed-thread)/u
const FAMILY_CLASS = /^chat-hidden-/u

function filesUnder(dir: string, ext: RegExp): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name)
    return e.isDirectory() ? filesUnder(p, ext) : ext.test(e.name) ? [p] : []
  })
}

/** Every literal test id and every `chat-hidden-` class name the app's source renders. */
function rendered(): { ids: Set<string>; classes: Set<string> } {
  const ids = new Set<string>()
  const classes = new Set<string>()
  for (const f of filesUnder(WEB, /\.tsx?$/u)) {
    const text = fs.readFileSync(f, 'utf8')
    for (const m of text.matchAll(/(?:data-testid=|testId[=:]\s*)\{?\s*["'`]([a-z0-9-]+)["'`]/gu)) ids.add(m[1])
    for (const m of text.matchAll(/(?<![a-z0-9-])(chat-hidden-[a-z0-9-]+)/gu)) classes.add(m[1])
  }
  return { ids, classes }
}

/** `line: id` of each test id or class of the family a spec's text waits for that the app does not render. */
function staleRefs(text: string, app: { ids: Set<string>; classes: Set<string> }): string[] {
  const out: string[] = []
  text.split('\n').forEach((line, i) => {
    const ids = [
      ...line.matchAll(/getByTestId\(\s*["'`]([a-z0-9-]+)["'`]/gu),
      ...line.matchAll(/data-testid=\\?["']([a-z0-9-]+)\\?["']/gu),
    ].map((m) => m[1])
    for (const id of ids) if (FAMILY_ID.test(id) && !app.ids.has(id)) out.push(`${i + 1}: test id ${id}`)
    for (const m of line.matchAll(/\.(chat-hidden-[a-z0-9-]+)/gu)) {
      if (FAMILY_CLASS.test(m[1]) && !app.classes.has(m[1])) out.push(`${i + 1}: class ${m[1]}`)
    }
  })
  return out
}

describe('browser specs wait only for hidden-parts test ids and classes the app draws', () => {
  const app = rendered()

  it('the source enumeration finds the drawing\'s ids and classes', () => {
    for (const id of ['hidden-mark', 'hidden-marks', 'hidden-thread-run', 'hidden-thread-fold', 'hidden-lines-text', 'hidden-about', 'hidden-card-id', 'msg-filed-thread']) {
      expect(app.ids.has(id), id).toBe(true)
    }
    for (const c of ['chat-hidden-mark', 'chat-hidden-marks', 'chat-hidden-threads']) expect(app.classes.has(c), c).toBe(true)
  })

  it('no spec or helper waits for an id or class of the family that the app no longer renders', () => {
    const specs = filesUnder(BROWSER, /\.ts$/u)
    expect(specs.length).toBeGreaterThan(100)
    let reading = 0
    const stale: string[] = []
    for (const f of specs) {
      const text = fs.readFileSync(f, 'utf8')
      if (/hidden-|chat-hidden-|msg-filed-thread/u.test(text)) reading++
      for (const s of staleRefs(text, app)) stale.push(`${path.relative(ROOT, f)}:${s}`)
    }
    expect(reading, 'specs that read the family').toBeGreaterThan(5)
    expect(stale, 'a spec waits for a hidden-parts id or class that web/src no longer renders: read the new drawing (hidden-card-lines.tsx) and wait for what it draws').toEqual([])
  })

  it('the check refuses an id or class the drawing does not render, in every form a spec writes it', () => {
    const planted = [
      "await expect(reply.getByTestId('hidden-run')).toHaveCount(1)",
      'el.querySelectorAll(\'[data-testid="hidden-fold-line"]\')',
      'hist.locator(\'.chat-hidden-run\')',
      "await expect(reply.getByTestId('hidden-thread-run')).toHaveCount(1)",
    ].join('\n')
    expect(staleRefs(planted, app)).toEqual(['1: test id hidden-run', '2: test id hidden-fold-line', '3: class chat-hidden-run'])
  })
})
