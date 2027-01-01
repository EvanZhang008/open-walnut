/**
 * A message announced to an open panel (`session:message-queued`) never shows what Walnut composed
 * around it for the model. The panel reads a stored line as a reload does only when the event names it
 * (`queuedText`; `rowText` beside a person's typed `message`), so an announcement of a line that Walnut
 * may have composed must. A start on an engine other than Claude Code announced the bare line: with the
 * panel already on the new session, its bubble held the hints and the carried conversation.
 */
import { readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { composeHinted, renderHintBlock } from '../../src/core/hints/hint-format'
import { frameAsWalnut } from '../../src/core/sessions/send-frame'
import { queuedRowSend, stripSendPrefixes } from '../../web/src/hooks/useSessionSend'

const ROOT = join(__dirname, '../..')
/** Announces what the person typed, before anything is composed around it. */
const TYPED_ONLY = new Set(['src/web/routes/session-chat.ts'])

describe('a queued line announced to an open panel', () => {
  it('every announcement names the stored line, except one of typed words alone', () => {
    const files = execFileSync('git', ['grep', '-l', 'emit(EventNames.SESSION_MESSAGE_QUEUED', '--', 'src'], { cwd: ROOT, encoding: 'utf8' }).trim().split('\n')
    expect(files.length).toBeGreaterThan(1)
    const bare = files.filter((f) => !TYPED_ONLY.has(f)).flatMap((f) => readFileSync(join(ROOT, f), 'utf8')
      .split('emit(EventNames.SESSION_MESSAGE_QUEUED').slice(1)
      .filter((after) => !after.slice(0, after.indexOf('], {')).includes('queuedText:')).map(() => f))
    expect(bare).toEqual([])
  })

  it('the stored line reads as the card and the words, with no block meant for the model', () => {
    const said = `${frameAsWalnut('Name a kite colour.', 'engine-switch')}\n\nAnd a rope length.`
    const stored = composeHinted(said, { before: [renderHintBlock('engine-switch', 'carried: PELICAN')], after: [renderHintBlock('rich-output', 'markdown first')] })
    expect(queuedRowSend(stored)).toBe(said)
  })

  it('a row of Walnut\'s words alone is shown as its card, never as an empty bubble', () => {
    const stored = composeHinted(frameAsWalnut('Name a kite colour.', 'engine-switch'), { before: [renderHintBlock('engine-switch', 'carried: PELICAN')], after: [] })
    expect(stripSendPrefixes(stored)).toContain('Name a kite colour.')
    expect(stripSendPrefixes(stored)).not.toContain('PELICAN')
  })
})
