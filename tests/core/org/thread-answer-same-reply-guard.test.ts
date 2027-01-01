/**
 * The same reply filed again under a message of his (the same `at` and `text`) is no change in
 * fileAnswer (src/core/org/thread-answer-write.ts), so a second writer's mark on it is lost unless
 * fileAnswer writes that mark. 2026-12-05: once the chat's read matched his row (full peel of what
 * Walnut puts around his words), it filed the turn's reply first, and the answered check's `judged`
 * on the same reply was dropped: the quoted hand-off settle and the hand-off hold could no longer
 * tell his answer from holding words.
 *
 * Every field of ThreadAnswer is read from the source and must be named here: a mark a same-reply
 * write carries (written, with a behaviour check below), or why a same reply never needs it written.
 * A new field fails until it is placed.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { emptyThreads, fileMessage, setAnswers, type ThreadAnswer } from '../../../src/core/org/threads-model.js'

const ROOT = path.resolve(__dirname, '../../..')

/** Marks a second write of the same reply carries, which fileAnswer writes. */
const WRITTEN: Record<string, string> = {
  judged: 'the answered check\'s verdict on the reply the chat\'s read filed first (that check was removed 2026-12-19; the mark stays on old data and fileAnswer still keeps it)',
}

/** Fields a same reply needs no second write of, and why. */
const SAME_OR_KEPT: Record<string, string> = {
  text: 'what makes it the same reply',
  at: 'what makes it the same reply',
  about: 'read off the same row\'s tasks line (thread-answer-rows.ts answerOfRow)',
  clipped: 'follows from the text, set by fileAnswer itself',
  from: 'a letter\'s answer has its own branch in fileAnswer (letterAnswerMissing)',
  part: 'a part equal to the whole reply reads the same, and a whole reply kept there never blocks a later, other part (fileAnswer `over`)',
  interim: 'set as the reply is filed, by the hand-off its turn made (thread-handed-on.ts handOffHold)',
  handedTo: 'beside `interim` only, written with it (handOffHold)',
  handedAsks: 'beside `handedTo` only, written with it from the hand-off\'s own note (thread-handed-on.ts handOffHold, reply-part-answers.ts)',
  handedAsksFound: 'beside `handedAsks` only, written with them by thread-handed-settle.ts when they were found in the request records for an older row, never by a reply\'s write; dropped with them when new holding words replace the row (fileAnswer)',
  handedSettledAt: 'beside `handedTo` only, written on the hand-off row by thread-handed-settle.ts from the request records, never by a reply\'s write; dropped when new holding words replace the row, which restart the wait (fileAnswer)',
  resultOfAsks: 'stamped by setAnswers on a result from the request records, settled within the turn that wrote it: a second write of the same reply reads the same records and the same turn (thread-handed-result.ts withResultOf)',
  whichMessage: 'which message it is, named at the end of every write of the store (which-message-name.ts)',
  sid: 'the same row\'s session',
  host: 'the same row\'s session',
  msgId: 'the same row\'s chat message (thread-answer-rows.ts answerOfRow); an answer stored without it is told by the words instead (earlierTurnAnswer)',
  filedAt: 'when it first reached his card: kept from the first write (ThreadAnswer.filedAt)',
  forAct: 'beside `part` only, written with it by reply-part-answers.ts partAnswer from the line\'s state; a whole reply read from the chat has no line, so never carries it',
}

function answerFields(): string[] {
  const src = fs.readFileSync(path.join(ROOT, 'src/core/org/thread-message-types.ts'), 'utf8')
  const start = src.indexOf('export interface ThreadAnswer {')
  const body = src.slice(start, src.indexOf('\n}', start))
  return [...body.matchAll(/^ {2}(\w+)\??:/gm)].map((m) => m[1]!)
}

describe('a same reply filed again keeps every mark its second writer carries', () => {
  it('every ThreadAnswer field is placed: written on a same reply, or why it needs no second write', () => {
    const fields = answerFields()
    expect(fields.length).toBeGreaterThan(5)
    expect(fields.sort(), 'a new ThreadAnswer field: write it in fileAnswer when a same reply carries it, or say why it needs no second write').toEqual(
      [...Object.keys(WRITTEN), ...Object.keys(SAME_OR_KEPT)].sort(),
    )
  })

  it('each written mark lands on the same reply filed first without it, with its first filedAt', () => {
    const at = '2026-12-01T09:00:00.000Z'
    const a = fileMessage(emptyThreads('garden-same-reply-node'), { text: 'When do the tulip bulbs go in?', via: 'chat', at })
    const reply: ThreadAnswer = { text: 'The bulbs go in next week, once the soil cools.', at: '2026-12-01T09:05:00.000Z' }
    const first = setAnswers(a.file, new Map([[a.message.id, reply]]), { filedAt: '2026-12-01T09:06:00.000Z' }).file
    for (const field of Object.keys(WRITTEN)) {
      const marked = { ...reply, [field]: true } as ThreadAnswer
      const r = setAnswers(first, new Map([[a.message.id, marked]]), { replace: true, filedAt: '2026-12-01T09:09:00.000Z' })
      expect(r.changed, field).toEqual([a.thread.id])
      expect(r.file.threads[0]!.messages[0]!.answer, field).toMatchObject({ [field]: true, filedAt: '2026-12-01T09:06:00.000Z' })
    }
  })
})
