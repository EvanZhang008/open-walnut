/**
 * The keys under a chat message (queued, waiting for a connection or a sign-in, failed, left the
 * queue) are the family's, and the chat stays quiet: at most one key a row is filled (the one that
 * sends the message on: the plain key, the main key when the send failed), every other key is the
 * quiet key, a throw-away with the red words (standard.md, the key family: `.btn-ghost`).
 *
 * 2026-12-18, the UI audit: the seven rows drew three looks. Five held bare `<button>`s that the
 * row's own rule drew (11 px muted words in a 20.5 px row) beside a 28 px main key, two a words key
 * of their own (`session-msg-retry-btn`, 11 px bold), and the sign-in note alone the family's keys
 * (the mismatch between the rows was already noted on 2026-11-23).
 *
 * What this reads (web/src and the shipped plugins; comments removed): every `<button>` under an
 * element whose class names `session-msg-queued-actions`.
 * 1. It is a family key at the row's size: `btn btn-sm`.
 * 2. One that only dismisses (key-row-scan's DISMISSAL words) or throws the message away (its words,
 *    or an arm of a `cond ? 'A' : 'B'`, start with Discard, Delete, Remove or Clear) is the quiet
 *    key, and the throw-away names `btn-danger`.
 * 3. At most one `<button>` of a row is filled (names no `btn-ghost`).
 * 4. No stylesheet (a .css file, a plugin's styles module) draws a `button` of that row by its tag:
 *    the family draws it.
 *
 * What it cannot see: a key a component draws (ContinueInNewFolderButton: the main key by its own
 * default, so a row may hold it and one filled `<button>` in the other arm of a choice); a row that
 * does not carry the class, and a rule that reaches the row's buttons through another class of the
 * row or of a parent; a key that is quiet or red in only one arm of its class; two filled keys that
 * stand in two arms of one choice read as two (write the choice inside one key's class or words);
 * words held in a variable; and what the scan itself cannot see (key-row-scan.ts).
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { keyFiles, pluginStyles } from './ui-standard-scan'
import { stripComments } from './source-text-scan'
import { DISMISSAL, className, elements, has, under } from './key-row-scan'

const ROOT = join(__dirname, '..', '..')
const ROW = 'session-msg-queued-actions'
const THROWN = /^(?:Discard|Delete|Remove|Clear)\b/
const words = (inner: string) => inner.replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim()
/** What a key can say: its words, and each arm when they are a choice of two (`cond ? 'A' : 'B'`). */
const sayings = (said: string) => {
  const arms = said.includes('?') ? [...said.matchAll(/['"`]([^'"`]+)['"`]/g)].map((m) => m[1]!.trim()) : []
  return arms.length ? arms : [said]
}

/** `{ line, words, why }` of every key under a chat message's actions row that is not the family's quiet row. */
export function findChatMessageKeys(source: string): { line: number; words: string; why: string }[] {
  const src = stripComments(source)
  const out: { line: number; words: string; why: string }[] = []
  for (const row of elements(src)) {
    if (!has(className(row.attrs), ROW)) continue
    let filled = 0
    for (const key of under(row)) {
      if (key.name !== 'button' || key.innerEnd < 0) continue
      const cls = className(key.attrs)
      const said = words(src.slice(key.innerStart, key.innerEnd))
      const say = (why: string) => out.push({ line: key.line, words: said, why })
      if (!has(cls, 'btn') || !has(cls, 'btn-sm')) { say('not the family key at the row size (btn btn-sm)'); continue }
      const quiet = has(cls, 'btn-ghost')
      const thrown = sayings(said).some((s) => THROWN.test(s))
      if ((thrown || DISMISSAL.test(said)) && !quiet) say('a dismissal or a throw-away that is not the quiet key (btn-ghost)')
      if (thrown && !has(cls, 'btn-danger')) say('a throw-away without the red words (btn-danger)')
      if (!quiet && ++filled > 1) say('a second filled key in one row: one key sends the message on, the rest are quiet (btn-ghost)')
    }
  }
  return out
}

/** A selector list cut at its commas, those inside brackets left alone (`:is(a, b)`). */
function selectors(prelude: string): string[] {
  const out: string[] = []
  let depth = 0
  let from = 0
  for (let i = 0; i < prelude.length; i++) {
    const c = prelude[i]!
    if (c === '(' || c === '[') depth++
    else if (c === ')' || c === ']') depth--
    else if (c === ',' && depth === 0) { out.push(prelude.slice(from, i)); from = i + 1 }
  }
  out.push(prelude.slice(from))
  return out.map((s) => s.replace(/\s+/g, ' ').trim()).filter(Boolean)
}

/** The selectors of a stylesheet that name the row and a `button` by its tag, inside an at-rule too. */
export function findRowButtonRules(css: string): string[] {
  const out: string[] = []
  for (const m of stripComments(css).matchAll(/([^{};]+)\{/g)) {
    for (const sel of selectors(m[1]!)) {
      if (/\.session-msg-queued-actions(?![\w-])/.test(sel) && /(?:^|[\s>+~(,])button(?![\w-])/.test(sel)) out.push(sel)
    }
  }
  return out
}

describe('the keys under a chat message are the family quiet row', () => {
  const rowFiles = keyFiles().filter((file) => readFileSync(file, 'utf8').includes(ROW))

  it('the rows are found: the chat, its queue notes, the agent wait note and the sign-in note', () => {
    expect(rowFiles.map((file) => relative(ROOT, file)).sort()).toEqual(expect.arrayContaining([
      'web/src/components/sessions/AgentWaitNote.tsx',
      'web/src/components/sessions/EngineSignInNote.tsx',
      'web/src/components/sessions/QueuedRowNotes.tsx',
      'web/src/components/sessions/SessionChatHistory.tsx',
    ]))
  })

  it('every key of such a row is the family key, at most one filled, a dismissal or a throw-away quiet, a throw-away red', () => {
    const found = rowFiles.flatMap((file) => findChatMessageKeys(readFileSync(file, 'utf8')).map((k) => `${relative(ROOT, file)}:${k.line} "${k.words}": ${k.why}`))
    expect(found, `A key under a chat message that is not the family's (.claude/skills/walnut-ui-requirements/standard.md, the key family, .btn-ghost):\n${found.join('\n')}`).toEqual([])
  })

  it('no stylesheet draws a button of the row by its tag', () => {
    const sheets: [string, string][] = [...keyFiles(['.css']).map((file) => [file, readFileSync(file, 'utf8')] as [string, string]), ...pluginStyles()]
    const found = sheets.flatMap(([file, css]) => findRowButtonRules(css).map((sel) => `${relative(ROOT, file)}: ${sel}`))
    expect(found, `A rule that draws the row's keys by hand; the family draws them (styles/buttons.css):\n${found.join('\n')}`).toEqual([])
  })

  it('finds a bare key, a filled dismissal, a grey throw-away and a second filled key, and passes the quiet row', () => {
    const row = (keys: string) => `<div className="session-msg-queued-actions">${keys}</div>`
    const whys = (keys: string) => findChatMessageKeys(row(keys)).map((k) => k.why)
    expect(whys('<button onClick={go}>Edit</button>')).toEqual(['not the family key at the row size (btn btn-sm)'])
    expect(whys('<button className="btn" onClick={go}>Send now</button>')).toEqual(['not the family key at the row size (btn btn-sm)'])
    expect(findChatMessageKeys(row('<button className="btn btn-sm">Send now</button><button className="btn btn-sm">Dismiss</button>')).map((k) => k.words)).toEqual(['Dismiss', 'Dismiss'])
    expect(whys('<button className="btn btn-sm btn-ghost">Discard message</button>')).toEqual(['a throw-away without the red words (btn-danger)'])
    expect(whys('<button className="btn btn-sm btn-ghost">Remove</button>')).toEqual(['a throw-away without the red words (btn-danger)'])
    expect(whys('<button className="btn btn-sm btn-ghost">{parked ? \'Discard message\' : \'Dismiss\'}</button>')).toEqual(['a throw-away without the red words (btn-danger)'])
    expect(whys('<button className="btn btn-sm btn-danger">Delete</button>')).toEqual(['a dismissal or a throw-away that is not the quiet key (btn-ghost)'])
    expect(whys('<button className="btn btn-sm">Install</button><button className="btn btn-sm">Retry</button>')).toEqual(['a second filled key in one row: one key sends the message on, the rest are quiet (btn-ghost)'])
    expect(whys('<button className="btn btn-sm btn-ghost">Edit</button><button className="btn btn-sm btn-ghost btn-danger">Delete</button>')).toEqual([])
    expect(whys('<button className="btn btn-sm btn-primary">Retry</button>{parked ? <button className="btn btn-sm btn-ghost btn-danger">Discard message</button> : <button className="btn btn-sm btn-ghost">Dismiss</button>}')).toEqual([])
    expect(whys('<button className="btn btn-sm">Install</button><button className={`btn btn-sm${quiet ? \' btn-ghost\' : \'\'}`}>{ready ? \'Send now\' : \'Retry\'}</button><button className="btn btn-sm btn-ghost btn-danger">Discard</button>')).toEqual([])
    expect(findChatMessageKeys('<span className="session-msg-queued-actions session-msg-left-queue-actions"><button className="btn btn-sm">Send again</button><button className="btn btn-sm btn-ghost">Dismiss</button></span>')).toEqual([])
    // A key outside such a row is not this guard's.
    expect(findChatMessageKeys('<div className="other-row"><button>Edit</button></div>')).toEqual([])
  })

  it('finds a rule on the row that names the button tag, in a media block and in a list too, and leaves a rule on its family keys', () => {
    expect(findRowButtonRules('.session-msg-queued-actions button:not(.btn) { color: red; }')).toEqual(['.session-msg-queued-actions button:not(.btn)'])
    expect(findRowButtonRules('.a, .session-msg-queued-actions > button:hover { color: red; }')).toEqual(['.session-msg-queued-actions > button:hover'])
    expect(findRowButtonRules('@media (max-width: 768px) { .session-msg-queued-actions button { min-height: 44px; } .b { c: d; } }')).toEqual(['.session-msg-queued-actions button'])
    expect(findRowButtonRules('.session-msg-queued-actions :is(a, button) { color: red; }')).toEqual(['.session-msg-queued-actions :is(a, button)'])
    expect(findRowButtonRules('.session-msg-queued-actions .btn { align-self: center; } .session-msg-queued-actions { gap: 8px; }')).toEqual([])
    expect(findRowButtonRules('.session-msg-queued-actions-wide button { color: red; } .other button { color: red; }')).toEqual([])
  })
})
