/**
 * No chat draws a message hint: a line under a message that says what Walnut
 * added serves no purpose for the reader. The
 * hints are for the model; the session's Raw input & output shows them. A history
 * row still carries `hints` (question numbers and the raw view read the kinds), so
 * this fails when a web component or page reads a message's `hints`, the read that
 * drawing such a line needs (e.g. a row component fed from `message.hints`).
 * The server half (no `added` hint items, no hint words in any read) is
 * tests/web/routes/hints-never-raw.test.ts.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dirname, '../../web/src')
const DIRS = ['components', 'pages']

/** Reads of a message's hints that are not drawing it, with why. */
const ALLOWED: Record<string, string> = {
  // The /api/v1/hints registry rows of Settings, not a message's.
  'components/settings/sections/MessageHintsGroup.tsx': 'the registry list in Settings',
  // Hands the row to its host's attachments line (user-row-attachments.ts): only the browser side
  // panel answers, with the page selection the person attached, never a hint's own words.
  'components/sessions/SessionMessage.tsx': 'the side panel draws the selection the person attached',
  // Only whether a row is the message a switch of engines brought its turns on (its kind): where the
  // stretch on the other engine stands in the chat.
  'components/sessions/task-stages.ts': 'the kind alone, to place what another engine did',
  // A mail rule's own hints (its matcher's notes per row, whenOfRows), not a message's.
  'components/settings/sections/MailRuleEditor.tsx': 'mail rule hints, a local of whenOfRows',
  // The hints a send with passage comments ASKS for (passage-comments.ts composeForSend), handed to
  // pending-hints for the model and taken back when the send does not go; no row's, never drawn.
  'components/sessions/SessionPanel.tsx': 'the doc-comments hint an outgoing send asks for, not a row\'s',
}

/** The code of a file, its comments taken out (a comment may name `.hints`). */
function code(file: string): string {
  return fs.readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
}

/** `x.hints`, `x?.hints`, `x['hints']`, `{ hints } = x`: a read of a row's hints. */
const READS_HINTS = /\??\.hints\b|\[['"]hints['"]\]|\{[^}]*\bhints\b[^}]*\}\s*=/

function files(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) return files(p)
    return /\.(tsx?|jsx?)$/.test(e.name) && !/\.test\./.test(e.name) ? [p] : []
  })
}

describe('no chat draws a message hint', () => {
  it('no web component or page reads a row\'s hints', () => {
    const readers = DIRS.flatMap((d) => files(path.join(ROOT, d)))
      .filter((f) => READS_HINTS.test(code(f)))
      .map((f) => path.relative(ROOT, f))
    expect(readers.filter((f) => !ALLOWED[f])).toEqual([])
    // An allowance whose file no longer reads hints is stale.
    expect(Object.keys(ALLOWED).filter((f) => !readers.includes(f))).toEqual([])
  })
})
