/**
 * Guard: whatever tells a session which button the user pressed tells it that it was a press, and names the
 * buttons that stood there (src/core/pressed-button.ts). 2026-12-24: a session read a pressed "I do it" as the
 * user's own words, with the card gone from its conversation, and waited for him for six days.
 *
 * Found from the source by the fields that hold a press, never by words: a letter's answered action, a Board
 * choice's option, the mark and the choices a thread message keeps (`picked`, `took`), the picked options of a
 * status answer, and the readers of a pressed label. Every function that reads one is in DELIVERS (it, or
 * the function named beside it, calls the shared line) or its file is in READS with why no session is told
 * anything there. A new reader fails here until it is put in one.
 *
 * What it cannot see: a delivery that reads none of these fields (it was handed the label as text). An
 * AskUserQuestion's answer is Claude Code's own tool result, built from the question it still holds.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dirname, '../..')
const code = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')

const PRESS = /\banswered\??\.(?:actionId|label)\b|\bhuman\.choice\b|\b(?:choice|answer|pick)\.option\b|\b(?:message|msg|m)\.(?:took|picked)\b|\banswer\.picked\b|\b(?:picksChoice|pickedLabel|buttonsIn|choiceIn|openingLabel)\(/

/** Each way a press reaches a session: the function that words it, and the code in it that adds the shared line. */
const DELIVERS: Array<{ kind: string; file: string; fn: string; tells: RegExp }> = [
  { kind: 'a letter\'s action', file: 'src/core/human-inbox/letter-ops.ts', fn: 'buildLetterDeliveryText', tells: /pressedButtonLine\(/ },
  { kind: 'a letter\'s action, sent as words (what is read)', file: 'src/core/human-inbox/letter-ops.ts', fn: 'buildLetterDeliveryText', tells: /pressedOnLetter\(/ },
  { kind: 'words read as a Board choice\'s option (told as typed)', file: 'src/core/boards/choice-follow-up.ts', fn: 'answerChoiceOnThread', tells: /\bsaid: input\.text\b/ },
  { kind: 'a card\'s option, to another task that left the decision to it (what is read)', file: 'src/core/sessions/standing-asks.ts', fn: 'endedHow', tells: /pressOf\(/ },
  { kind: 'a card\'s option, to another task (its words)', file: 'src/core/sessions/standing-asks.ts', fn: 'endedBody', tells: /pressedThere\(/ },
  { kind: 'a Board choice', file: 'src/core/boards/board-delivery.ts', fn: 'buildChoicePrompt', tells: /pressedButtonLine\(/ },
  { kind: 'a thread card\'s option (what is read)', file: 'src/core/org/thread-capture.ts', fn: 'prepareThreadCapture', tells: /pressOf\(/ },
  { kind: 'a question\'s option on its own thread (what is read)', file: 'src/core/org/thread-capture.ts', fn: 'askThreadCapture', tells: /pressedOnThread\(/ },
  { kind: 'a thread card\'s option (its words)', file: 'src/core/org/thread-capture.ts', fn: 'threadHintText', tells: /s\.pressed\) text \+= ` \$\{pressedButtonLine\(/ },
  { kind: 'a thread card\'s option, the leader out of reach', file: 'src/core/org/card-note.ts', fn: 'cardNoteText', tells: /pressedButtonLine\(/ },
  { kind: 'several replies in one message', file: 'src/core/org/thread-reply.ts', fn: 'sendRepliesTimed', tells: /pressedButtonLine\(/ },
  { kind: 'a status ask\'s option', file: 'src/core/hints/hint-send.ts', fn: 'threadHintWithPress', tells: /pressedOnAsk\(/ },
]

/** Files that read a press and tell no session of it in words of their own, with why. */
const READS: Record<string, string> = {
  'src/core/sessions/report-asks-now.ts': 'whether his line in the chat opens with a choice of the report\'s question: one that does is never told as "no option chosen"',
  'src/core/ask-options.ts': 'the matcher of a choice, for the readers here and the shared line',
  'src/core/org/ask-alike.ts': 'the question and choices a card asked before his reply took them off it (askedExactly): which question it was, not what he pressed',
  'src/core/org/ask-named-again.ts': 'moves what a card holds of a question to the id its task says it has, the mark of his press with it; the session heard the press then',
  'src/core/org/card-decision.ts': 'whether a card ever asked a decision id (hadDecision): the id of the question his reply took, not his pick',
  'src/core/org/his-answers.ts': 'which decisions he answered, for the task that asks one again: a refusal says it there (ask-repeat.ts)',
  'src/core/boards/board-choice-answer.ts': 'records the answer and delivers buildChoicePrompt\'s text',
  'src/core/boards/board-items.ts': 'the Board\'s own record',
  'src/core/private-tasks/sync-gate.ts': 'acts on the press itself (sends or keeps the task); the asking session hears it as any letter\'s answer',
  'src/core/human-inbox/duplicate-letter.ts': 'whether a letter still waits',
  'src/core/human-inbox/replica-state.ts': 'whether a turn is the same answer',
  'src/core/human-inbox/store.ts': 'a refusal to whoever answers twice',
  'src/core/offline-merge/apply-inbox-reply.ts': 'whether a turn is the same answer',
  'src/core/org/card-pointer.ts': 'whether his words ended the decision a task points at: that task is told by card-answered.ts, the holder had the press',
  'src/core/org/choice-thread-model.ts': 'the choice\'s thread as he sees it',
  'src/core/org/follow-up-answer.ts': 'a quiet note after his words already reached the session: which option the Board read in them',
  'src/core/org/thread-pressed.ts': 'the reader of the marks for the shared line',
  'src/core/org/thread-questions-lost.ts': 'finds the question an old answer of his was on, to put it back on the thread; the session heard the press then',
  'src/core/org/same-question.ts': 'which question a message of his stands with, on an older row; the session heard the press then',
  'src/core/org/thread-return.ts': 'the mark itself, and whether his words wait for an answer',
  'src/core/org/thread-take-back.ts': 'puts the decision back when he takes his words back',
  'src/core/org/threads-model.ts': 'files his message with the mark',
  'src/core/org/thread-requests-write.ts': 'keeps a choice typed on a card on the question the card shows, as its message is filed',
  'src/core/org/unnamed-answer.ts': 'whether a choice of his still has no word after it, so that words naming no question are not taken for an answer; the session heard the press then',
  'src/core/pressed-button.ts': 'the matcher of a label and the shared line itself',
  'src/core/sessions/letter-pointer.ts': 'whether a letter was withdrawn',
  'src/core/user-status.ts': 'the web\'s and the phone\'s text of his answer: his message, so Walnut\'s line rides beside it (hint-send.ts)',
  'src/web/routes/human-inbox-replica.ts': 'whether a turn is the same answer',
  'src/integrations/mail/approvals.ts': 'a mail draft\'s own letter: the press sends the draft, no session reads it',
}

function sources(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = `${dir}/${e.name}`
    if (e.isDirectory()) sources(rel, out)
    else if (/\.ts$/.test(e.name) && !/\.(?:test|d)\.ts$/.test(e.name)) out.push(rel)
  }
  return out
}

/** A top-level function's code, its name to the next line that closes it. */
function bodyOf(file: string, fn: string): string {
  const src = code(file)
  const at = src.search(new RegExp(`^(?:export )?(?:async )?function ${fn}\\b`, 'm'))
  if (at < 0) return ''
  const end = src.indexOf('\n}\n', at)
  return src.slice(at, end < 0 ? undefined : end)
}

describe('a pressed button reaches a session as a press', () => {
  it.each(DELIVERS)('$kind: $fn adds the shared line', ({ file, fn, tells }) => {
    expect(bodyOf(file, fn), `${fn} is no longer in ${file}: name the function that words this press now`).not.toBe('')
    expect(bodyOf(file, fn)).toMatch(tells)
  })

  it('every reader of a press is a delivery with the line, or says why it tells no session', () => {
    const readers = ['src/core', 'src/web', 'src/providers', 'src/integrations'].flatMap((d) => sources(d)).filter((f) => PRESS.test(code(f)))
    const known = new Set([...DELIVERS.map((d) => d.file), ...Object.keys(READS)])
    expect(readers.filter((f) => !known.has(f)), 'reads a pressed button: tell the session with pressedButtonLine (add it to DELIVERS), or say in READS why no session is told').toEqual([])
    expect(Object.keys(READS).filter((f) => !readers.includes(f)), 'no longer reads a press: take it off the list').toEqual([])
  })

  it('a function that reads a press in a delivering file is one of its deliveries, or a reader named here', () => {
    const inFile: Record<string, string[]> = {
      // The answer's bus event, the replica's and the primary's turn: each hands the label to buildLetterDeliveryText,
      // and the delivery itself, which keeps what he picked beside that text for his own page.
      'src/core/human-inbox/letter-ops.ts': ['emitLetterAnswered', 'answerLetterAndDeliver', 'deliverPendingAnswer', 'deliverLetterToOrigin'],
      // Whether his words ended the question (a press does not), and whether the question his Acknowledge names was over before it.
      'src/core/org/thread-capture.ts': ['endsAskThread', 'closesNothing'],
    }
    for (const file of new Set(DELIVERS.map((d) => d.file))) {
      const names = [...code(file).matchAll(/^(?:export )?(?:async )?function (\w+)/gm)].map((m) => m[1]!)
      const reading = names.filter((fn) => PRESS.test(bodyOf(file, fn)))
      const allowed = new Set([...DELIVERS.filter((d) => d.file === file).map((d) => d.fn), ...(inFile[file] ?? [])])
      expect(reading.filter((fn) => !allowed.has(fn)), `${file}: a new reader of a press`).toEqual([])
    }
  })
})
