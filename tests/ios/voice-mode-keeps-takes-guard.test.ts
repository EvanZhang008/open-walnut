/**
 * Phone voice mode never deletes a take on its own once someone could have spoken in it.
 *
 * 2026-12-20: the person tapped the mic while an answer was read, talked, then tapped again.
 * The pause detector (it reads loudness only) had heard nothing, so the tap "paused" and the
 * take was deleted: their words were gone, nowhere to retry. The same delete ran on five other
 * automatic paths (a quiet minute, leaving Walnut, an answer or a card arriving, a reading as
 * it is written). Now a take that ran `keepsTakeAfter` goes to the engine or is kept with Retry
 * (`yieldTake`), and only Cancel or a tap at once deletes one (`discardTake`).
 *
 * This finds every delete in voice mode's source (`recorder.cancel()`, `discardTake(`) and the
 * function it sits in, and fails on one outside the list below: a new automatic path that
 * deletes a take has to go through `yieldTake` (or `endQuietTake`), or be added here on purpose.
 */
import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const stores = join(import.meta.dirname, '../../ios-native/Walnut/Stores')

/** Source without its comments, so a word in a comment never counts as code. */
const code = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').map((l) => l.replace(/\/\/.*$/, '')).join('\n')

/** Each delete in `src`, with the function it is in. */
export function deletes(src: string): { call: string; fn: string }[] {
  const out: { call: string; fn: string }[] = []
  let fn = '(top level)'
  for (const line of code(src).split('\n')) {
    const decl = /\bfunc\s+(\w+)\s*[(<]/.exec(line)
    if (decl) fn = decl[1]
    // A computed property or an initializer is a body of its own.
    if (/^\s*(private\s+|static\s+)*var\s+\w+\s*:[^=]*\{\s*$/.test(line) || /^\s*init\s*\(/.test(line)) fn = '(other)'
    if (/\brecorder\??\.cancel\(/.test(line)) out.push({ call: 'recorder.cancel()', fn })
    // The recorder's other deletes of a kept take: voice mode calls none of them.
    if (/\brecorder\??\.(?:discardPending|discardFailed|discard)\w*\(/.test(line)) out.push({ call: 'recorder.discard', fn })
    if (/\bdiscardTake\s*\(/.test(line) && decl?.[1] !== 'discardTake') out.push({ call: 'discardTake', fn })
  }
  return out
}

/** Where a delete is right: the person's Cancel, a tap or a departure before anything could be said. */
const ALLOWED: Record<string, string[]> = {
  'recorder.cancel()': ['discardTake', 'yieldTake', 'endQuietTake', 'cancelTake'],
  discardTake: ['cancelTake', 'handsFreeMicTapped', 'appWillResign'],
  'recorder.discard': [],
}

const files = readdirSync(stores).filter((f) => f.startsWith('VoiceModeController') && f.endsWith('.swift'))

describe('voice mode keeps every take someone could have spoken in', () => {
  it('reads voice mode source', () => {
    expect(files.length).toBeGreaterThanOrEqual(3)
  })

  it('deletes a take only on the listed paths', () => {
    const wrong: string[] = []
    for (const f of files) {
      for (const d of deletes(readFileSync(join(stores, f), 'utf8'))) {
        if (!ALLOWED[d.call].includes(d.fn)) wrong.push(`${f}: ${d.call} in ${d.fn}`)
      }
    }
    expect(wrong).toEqual([])
  })

  it('the automatic endings keep a take someone may have spoken in', () => {
    const src = code(files.map((f) => readFileSync(join(stores, f), 'utf8')).join('\n'))
    const body = (name: string) => new RegExp(`func ${name}\\([^)]*\\)[^{]*\\{([\\s\\S]*?)\\n {4}\\}`).exec(src)?.[1] ?? ''
    // The delete sits in the branch of a take nobody could have spoken in.
    expect(body('yieldTake')).toMatch(/if keep \{\s*recorder\.preserveAndStop[\s\S]*\} else \{\s*recorder\.cancel\(\)/)
    expect(body('yieldTake')).toMatch(/let keep = takePreRoll >= Self\.bargeInPreRoll \|\| takeRanAMoment && \(takeMayHoldWords \|\| nearSpeech\)\n/)
    // A take the person opened (a tap, talking over) never gives way to what arrives.
    expect(src).toMatch(/var takeMayHoldWords: Bool \{ detector\.hasSpeech \|\| takeFromTap \}/)
    // Leaving Walnut sends a take that ran a moment to the engine.
    expect(body('appWillResign')).toMatch(/if detector\.hasSpeech \|\| takeRanAMoment \{[\s\S]*finishTake\(\)[\s\S]*\} else \{[\s\S]*discardTake\(/)
    // A take whose sound stopped under it is kept.
    expect(body('keepStoppedTake')).toMatch(/recorder\.preserveAndStop/)
    // A kept take transcribed on return is shown with Send again, never dropped.
    expect(src).toMatch(/recorder\.onDrainedText = \{[\s\S]*?self\.unsentText = trimmed/)
    // A tap deletes only a take that did not run a moment.
    expect(body('handsFreeMicTapped')).toMatch(/else if takeRanAMoment \{[\s\S]*\} else \{[\s\S]*discardTake\(/)
    expect(body('endQuietTake')).toMatch(/if nearSpeech \{\s*recorder\.preserveAndStop[\s\S]*\} else \{\s*recorder\.cancel\(\)/)
  })

  it('self-test: a new automatic delete fails', () => {
    const planted = `
      func whenACardComes() {
          if recorder.state == .recording { recorder.cancel() }
      }
      func onQuiet() { discardTake(reason: "quiet") }
      func onAway() { recorder?.cancel() }
      func onReturn() { recorder.discardPending(id) }
    `
    const found = deletes(planted).filter((d) => !ALLOWED[d.call].includes(d.fn))
    expect(found.map((d) => d.fn)).toEqual(['whenACardComes', 'onQuiet', 'onAway', 'onReturn'])
  })
})
