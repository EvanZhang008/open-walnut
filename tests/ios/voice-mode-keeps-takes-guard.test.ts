/**
 * Phone voice mode never deletes a take on its own once someone could have spoken in it.
 *
 * 2026-12-20: the person tapped the mic while an answer was read, talked, then tapped again.
 * The pause detector (it reads loudness only) had heard nothing, so the tap "paused" and the
 * take was deleted: their words were gone, nowhere to retry. The same delete ran on five other
 * automatic paths (a quiet minute, leaving Walnut, an answer or a card arriving, a reading as
 * it is written). Since 2026-12-26 how long it ran does not matter: a take with any sound over the
 * room goes to the engine or is kept with Retry (`endTake`), and only Cancel, or a tap on a take
 * with no such sound, deletes one (`discardTake`; `noteNoWords` when the engine found no words too).
 *
 * This finds every delete in voice mode's source (`recorder.cancel()`, `discardTake(`) and the
 * function it sits in, and fails on one outside the list below: a new automatic path that
 * deletes a take has to go through `endTake`, or be added here on purpose.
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
  'recorder.cancel()': ['discardTake', 'endTake', 'cancelTake'],
  discardTake: ['cancelTake', 'handsFreeMicTapped', 'appWillResign'],
  'recorder.discard': ['noteNoWords'],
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
    expect(body('endTake')).toMatch(/if keep \{[^}]*recorder\.preserveAndStop[\s\S]*\} else \{\s*recorder\.cancel\(\)/)
    expect(body('yieldTake')).toMatch(/keep: takePreRoll >= Self\.bargeInPreRoll \|\| takeStartedAt != nil && \(takeMayHoldWords \|\| takeIsWorthKeeping\)\)/)
    expect(body('endQuietTake')).toMatch(/keep: takeIsWorthKeeping \|\|/)
    // Only a take that stood by while the session worked, in a noise, asks for more than a sound.
    expect(src).toMatch(/var takeIsWorthKeeping: Bool \{\s*guard takeStandsBy else \{ return takeHeldASound \}\s*return detector\.mayJustHaveBegun \|\| detector\.heardSoftVoice \|\| detector\.isInAQuietRoom && takeRoseOverRoom/)
    // The engine found no words and the take held no sound over the room: only then it goes.
    expect(body('noteNoWords')).toMatch(/if heldASound \{ keptNote = Self\.noWordsNote \} else if let id \{ recorder\.discardKept\(id: id\) \}/)
    // A take the person opened (a tap, talking over) never gives way to what arrives.
    expect(src).toMatch(/var takeMayHoldWords: Bool \{ detector\.hasSpeech \|\| takeFromTap \}/)
    // Leaving Walnut sends a take that ran a moment to the engine.
    expect(body('appWillResign')).toMatch(/if detector\.hasSpeech \|\| takeRanAMoment \|\| takeHeldASound \{[\s\S]*finishTake\(\)[\s\S]*\} else \{[\s\S]*discardTake\(/)
    // A take whose sound stopped under it is kept.
    expect(body('keepStoppedTake')).toMatch(/endTake\(why, keep: true\)/)
    // A kept take transcribed on return, or after a call cut it off, is shown with Send again.
    expect(src).toMatch(/recorder\.onDrainedText = show/)
    expect(src).toMatch(/recorder\.onAutoStopText = show/)
    // Closing voice mode keeps the take it was in.
    expect(body('shutDown')).toMatch(/yieldTake\([\s\S]*recorder\.preserveAndStop/)
    // A tap deletes only a take that did not run a moment and held no sound.
    expect(body('handsFreeMicTapped')).toMatch(/else if takeRanAMoment \|\| takeHeldASound \{[\s\S]*\} else \{[\s\S]*discardTake\(/)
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
