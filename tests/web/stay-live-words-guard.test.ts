/**
 * Guard: what a greyed thread card's WORDS link to still opens (2026-12-13, the user, paraphrased: he
 * acknowledges a card and later comes back to open the proof it links to). What he could DO on it is
 * gone (stay-label.tsx quietControls, thread-ack-stay.css); what is inside [data-stay-live] is left
 * live. The one rule: every words renderer marks its own root live (web/src/utils/stay-live.ts), so
 * every block of words on every greyable card is live without a mark per surface. Read from the
 * source with its comments left out (tests/helpers/source-literals.ts):
 *  - every element a words renderer (RENDERERS) writes HTML into, or the root holding it, spreads
 *    STAY_LIVE;
 *  - every file that draws a greyable card or box (the org folder's components, and the chat's thread
 *    card with the files of its own it draws), and every file they import, that writes HTML of its own
 *    (`dangerouslySetInnerHTML`) is a renderer, or is listed in NOT_WORDS with why it is no card's words.
 *    A new words container fails here until it is marked or listed;
 *  - every component a renderer draws that takes a click is classed in WORDS_PARTS: one that writes
 *    (a send, a choice) spreads STAY_QUIET and stays quiet on a greyed card; any other says why it
 *    changes nothing on the server or the card.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { blankComments } from '../helpers/source-literals'
import { STAY_LIVE, STAY_QUIET } from '../../web/src/utils/stay-live'

const LIVE_ATTR = Object.keys(STAY_LIVE)[0]!
const QUIET_ATTR = Object.keys(STAY_QUIET)[0]!
const codeOf = (f: string) => blankComments(fs.readFileSync(f, 'utf8'))

/** The words renderers: each element of theirs that takes HTML, with where its live mark is. */
const RENDERERS: Record<string, { component: string; nested?: Record<string, string> }> = {
  'web/src/components/common/AgentText.tsx': { component: 'AgentText' },
  'web/src/components/chat/RichBlocks.tsx': {
    component: 'RichMarkdown',
    // Drawn only inside RichMarkdown's own `rich-blocks` root, which is marked.
    nested: { RichChunkView: 'one chunk of a rich message, drawn only inside the marked rich-blocks root' },
  },
}
/** Files reached from a greyable card that write HTML of their own, and why that is no card's words. */
const NOT_WORDS: Record<string, string> = {
  'web/src/components/org/OrgBrief.tsx': 'the Brief: a page of its own, never a thread card nor drawn in one',
  'web/src/components/sessions/SessionPanel.tsx': 'the node\'s chat beside its Threads (OrgNodeDetail.tsx, OrgSidePanel.tsx): its messages are no card; the thread cards it draws are chat-thread-card.tsx, guarded here',
}
/** Every component a renderer draws that takes a click: whether it writes, and why. */
const WORDS_PARTS: Record<string, { writes: boolean; why: string }> = {
  'web/src/components/chat/IslandResultCard.tsx': { writes: true, why: 'Send to AI sends the island\'s result to the session; its x dismisses it: quiet on a greyed card' },
  'web/src/components/common/Lightbox.tsx': { writes: false, why: 'a picture opened whole, and its close: nothing written, the card unchanged' },
}
/**
 * Every key a renderer's HTML helpers write as a string (code-block.ts), by its action name, with what
 * it does: wired by code-block-actions.ts's one document listener, never a React handler. None writes.
 */
const HTML_KEYS: Record<string, string> = {
  copy: 'copies the block to the clipboard',
  wrap: 'wraps its long lines; kept in this tab only (sessionStorage)',
  fold: 'shows fewer lines of a long block; kept in this tab only',
  expand: 'shows every line of a long block; kept in this tab only',
}

/** Each JSX opening tag of `name` (any name when `name` is a pattern), whole to its closing `>` at depth 0. */
function openingTags(code: string, name: string): Array<{ at: number; text: string }> {
  const out: Array<{ at: number; text: string }> = []
  const re = new RegExp(`<(?:${name})\\b`, 'g')
  for (let m = re.exec(code); m; m = re.exec(code)) {
    let depth = 0
    let i = m.index + 1
    for (; i < code.length; i++) {
      const c = code[i]
      if (c === '{') depth++
      else if (c === '}') depth--
      else if (c === '>' && depth === 0 && code[i - 1] !== '=') break
    }
    out.push({ at: m.index, text: code.slice(m.index, i + 1) })
  }
  return out
}

/** The local .tsx/.ts files `file` imports (`@/` and relative), resolved. */
function importsOf(file: string): string[] {
  const out: string[] = []
  for (const m of codeOf(file).matchAll(/\bfrom\s+'((?:@\/|\.\.?\/)[^']+)'/g)) {
    const spec = m[1]!
    const base = spec.startsWith('@/') ? path.join('web/src', spec.slice(2)) : path.join(path.dirname(file), spec)
    for (const ext of ['.tsx', '.ts', '/index.tsx', '/index.ts']) {
      const p = `${base}${ext}`.split(path.sep).join('/')
      if (fs.existsSync(p)) { out.push(p); break }
    }
  }
  return out
}

/**
 * Every file that draws a greyable card or box: the org folder's components, and each chat file that
 * greys a card in place (it draws a StayLabel or marks a greyed box) with the chat files it imports.
 */
function greyableFiles(): string[] {
  const org = fs.readdirSync('web/src/components/org').filter((f) => f.endsWith('.tsx')).map((f) => `web/src/components/org/${f}`)
  const sessions = fs.readdirSync('web/src/components/sessions').filter((f) => f.endsWith('.tsx')).map((f) => `web/src/components/sessions/${f}`)
  const greys = sessions.filter((f) => /<StayLabel\b|'data-ack-stay-box'/.test(codeOf(f)))
  const own = greys.flatMap((f) => importsOf(f).filter((p) => p.startsWith('web/src/components/sessions/') && p.endsWith('.tsx')))
  return [...new Set([...org, ...greys, ...own])].sort()
}

describe('the words of a greyed card stay live', () => {
  it('each words renderer marks every element it writes HTML into live', () => {
    for (const [file, r] of Object.entries(RENDERERS)) {
      const code = codeOf(file)
      expect(new RegExp(`export function ${r.component}\\b`).test(code), `${file} draws ${r.component}`).toBe(true)
      const html = openingTags(code, '[A-Za-z][\\w.]*').filter((t) => /\bdangerouslySetInnerHTML=/.test(t.text))
      expect(html.length, `${file} writes HTML`).toBeGreaterThan(0)
      for (const t of html) {
        if (/\.\.\.STAY_LIVE\b/.test(t.text)) continue
        // An element nested in a marked root: the function it is drawn in is listed with why.
        const fn = [...code.slice(0, t.at).matchAll(/function (\w+)\(/g)].pop()?.[1] ?? ''
        expect(r.nested?.[fn], `${file}:${code.slice(0, t.at).split('\n').length} writes HTML (in ${fn}) without {...STAY_LIVE}: mark it, or list it as nested in a marked root`).toBeTruthy()
      }
      // Rich messages: the root the nested chunks are drawn in is the marked one.
      if (r.nested) {
        const roots = openingTags(code, 'div').filter((t) => /className="rich-blocks"/.test(t.text))
        expect(roots.length).toBe(1)
        expect(roots[0]!.text).toMatch(/\.\.\.STAY_LIVE\b/)
      }
    }
  })

  it('the constants are the marks quietControls and the stylesheet read', () => {
    expect(LIVE_ATTR).toBe('data-stay-live')
    const label = codeOf('web/src/components/org/stay-label.tsx')
    expect(label).toMatch(/\bSTAY_LIVE_SELECTOR\b/)
    expect(label).toMatch(/\bSTAY_QUIET_SELECTOR\b/)
    const css = fs.readFileSync('web/src/styles/thread-ack-stay.css', 'utf8')
    // Taken from what is not live: neither the words nor the stay's own label (stay-label.tsx isLive reads both).
    expect(css).toContain(`:not([${LIVE_ATTR}], [${LIVE_ATTR}] *, .thread-ack-stay-label, .thread-ack-stay-label *)`)
    // Given back to the live, but a quiet part: the marked element itself or inside it (isLive's closest()).
    expect(css).toContain(`:is([${LIVE_ATTR}], [${LIVE_ATTR}] *):not(:disabled, [${QUIET_ATTR}], [${QUIET_ATTR}] *) { pointer-events: auto; }`)
    expect(css).toContain(`:is([${QUIET_ATTR}], [${QUIET_ATTR}] *) {`)
  })

  it('every words container reached from a greyable card is a marked renderer or listed', () => {
    const files = greyableFiles()
    expect(files).toContain('web/src/components/sessions/chat-thread-card.tsx')
    expect(files).toContain('web/src/components/sessions/chat-card-reply.tsx')
    const reached = [...new Set([...files, ...files.flatMap(importsOf)])].filter((f) => f.endsWith('.tsx')).sort()
    const writers = reached.filter((f) => /\bdangerouslySetInnerHTML=/.test(codeOf(f)))
    for (const f of writers) {
      expect(!!RENDERERS[f] || !!NOT_WORDS[f], `${f} writes HTML on or near a greyable card: mark its root {...STAY_LIVE} and list it in RENDERERS, or say in NOT_WORDS why it is no card's words`).toBe(true)
    }
    for (const f of Object.keys(NOT_WORDS)) expect(writers, `${f} no longer writes HTML near a card: drop it from NOT_WORDS`).toContain(f)
    // The renderers are what the cards draw their words with.
    const drawn = files.map(codeOf).join('\n')
    for (const r of Object.values(RENDERERS)) expect(new RegExp(`<${r.component}\\b`).test(drawn), `a greyable card draws <${r.component}>`).toBe(true)
  })

  it('every part a renderer draws that takes a click is classed; one that writes stays quiet', () => {
    const parts = Object.keys(RENDERERS)
      .flatMap(importsOf)
      .filter((f) => f.endsWith('.tsx') && !RENDERERS[f] && /<button\b|\bonClick=/.test(codeOf(f)))
    for (const f of parts) expect(WORDS_PARTS[f], `${f} is drawn inside a card's words and takes a click: class it in WORDS_PARTS`).toBeTruthy()
    for (const f of Object.keys(WORDS_PARTS)) expect(parts, `${f} is no longer such a part`).toContain(f)
    for (const [f, p] of Object.entries(WORDS_PARTS)) {
      expect(/\.\.\.STAY_QUIET\b/.test(codeOf(f)), `${f}: ${p.why}`).toBe(p.writes)
    }
  })

  it('every key a renderer\'s HTML helpers write as a string is listed by its action; none writes', () => {
    // The .ts helpers reached from the renderers, followed through their own imports.
    const seen = new Set<string>()
    const todo = Object.keys(RENDERERS).flatMap(importsOf).filter((f) => f.endsWith('.ts'))
    while (todo.length) {
      const f = todo.pop()!
      if (seen.has(f)) continue
      seen.add(f)
      todo.push(...importsOf(f).filter((p) => p.endsWith('.ts')))
    }
    expect(seen).toContain('web/src/utils/code-block.ts')
    const actions: string[] = []
    for (const f of seen) {
      const code = codeOf(f)
      for (const m of code.matchAll(/<button\b[^>]*>/g)) {
        const action = /data-md-code-action="(\w+)"/.exec(m[0])?.[1]
        expect(action, `${f}:${code.slice(0, m.index).split('\n').length} writes a <button> with no data-md-code-action: give it one and list it in HTML_KEYS`).toBeTruthy()
        actions.push(action!)
      }
    }
    for (const a of actions) expect(HTML_KEYS[a], `the "${a}" key in a card's words: list it in HTML_KEYS with what it does (quiet it if it writes)`).toBeTruthy()
    expect([...new Set(actions)].sort(), 'HTML_KEYS lists only keys still written').toEqual(Object.keys(HTML_KEYS).sort())
    // Their one listener sends nothing to the server.
    expect(codeOf('web/src/utils/code-block-actions.ts')).not.toMatch(/\bfetch\(|\bsendBeacon\(|from '@\/api\//)
  })
})
