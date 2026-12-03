/**
 * With threads_reply_is_card not in force, a thread that holds a reply's part whole from a time the
 * switch was on reads and writes as before the experiment (review round 1, S4;
 * reply-is-card-switch.ts descriptionNow, threads-model.ts updateThread): `reply` and nothing else is
 * its description, so the same words sent again are not news and the whole never counts.
 * Invented garden data.
 */
import { describe, it, expect, afterEach } from 'vitest'
import { emptyThreads, fileMessage, updateThread } from '../../../src/core/org/threads-model.js'
import { descriptionNow, setReplyIsCard } from '../../../src/core/org/reply-is-card-switch.js'
import { setReplyTag } from '../../../src/core/org/reply-card-switch.js'
import { setOneMatter } from '../../../src/core/org/thread-one-matter.js'
import { newWords, lineOutcome } from '../../../src/core/sessions/status-thread-line.js'
import { saysWhatStands } from '../../../src/core/org/reply-card-op.js'
import { cardView } from '../../../src/core/org/thread-view.js'

const at = (min: number) => new Date(Date.UTC(2026, 11, 2, 9, min)).toISOString()
const BY = 'task:lead-1' as const
const replyIsCard = (on: boolean) => { setReplyIsCard(on); setReplyTag(on); setOneMatter(on) }
afterEach(() => replyIsCard(false))

const LONG = `The fence plan:\n\n${'Posts every two metres along the north side, the wire stretched from the corner post. '.repeat(40).trim()}`

/** A thread written while the switch was on: its description a long part, kept whole. */
function fromSwitchOn() {
  replyIsCard(true)
  let f = fileMessage(emptyThreads('lead-1'), { text: 'what is the fence plan?', via: 'chat', at: at(0) }).file
  const id = f.threads[0].id
  const r = updateThread(f, id, { title: 'Orchard fence', state: 'answered', reply: LONG, reply_is: 'reply' }, BY, at(1), undefined, { line: true })
  f = r.file
  replyIsCard(false)
  return { f, id, t: r.thread }
}

describe('switch off: a thread holding a reply whole reads as before the experiment', () => {
  it('its description is reply alone; on, the whole', () => {
    const { t } = fromSwitchOn()
    expect(t.replyWhole).toBe(LONG)
    expect(descriptionNow(t)).toBe(t.reply)
    replyIsCard(true)
    expect(descriptionNow(t)).toBe(LONG)
  })

  it('the line pipeline\'s compares: the same words as reply are not new, the whole is', () => {
    const { t } = fromSwitchOn()
    expect(newWords(t, t.reply)).toBe(false)
    expect(newWords(t, LONG)).toBe(true)
    expect(saysWhatStands(t, 'answered', t.reply)).toBe(true)
    expect(saysWhatStands(t, 'answered', LONG)).toBe(false)
    // A status line that repeats the card's words writes nothing.
    expect(lineOutcome(t, { id: t.id, title: t.title, state: 'answered', progress: t.reply }, 'lead-1').why).toBe('same')
  })

  it('a write of the same reply changes nothing; another reply replaces it and drops the whole', () => {
    const { f, id, t } = fromSwitchOn()
    const same = updateThread(f, id, { reply: t.reply }, BY, at(5)).thread
    expect(same.reply).toBe(t.reply)
    expect(same.replyAt).toBe(t.replyAt)
    expect(same.replyWhole).toBe(LONG)
    const other = updateThread(f, id, { reply: 'Gate on Friday.' }, BY, at(6)).thread
    expect(other.reply).toBe('Gate on Friday.')
    expect(other.replyWhole).toBeUndefined()
  })

  it('the card without the reply option shows reply, never the whole', () => {
    const { t } = fromSwitchOn()
    expect(cardView(t).summary.text).toBe(t.reply)
  })
})
