/** Words made for a message and never read aloud stand in the chat once: in the later answer that covers that message as well. */
import { describe, expect, it } from 'vitest'
import { saidAloudNote } from '../../src/core/sessions/voice-aside.js'
import { rowsSaidInstead } from '../../web/src/components/sessions/said-instead'

const row = (text?: string) => ({ text })

describe('rowsSaidInstead', () => {
  it('leaves out the words another answer stands for, through a run of them, and nothing else', () => {
    const said = row(saidAloudNote('Zero.', 'z', 'm0'))
    const one = row(saidAloudNote('One.', 'a', 'm1')), two = row(saidAloudNote('One. Two.', 'b', 'm2', 'm1')), three = row(saidAloudNote('One. Two. Three.', 'c', 'm3', 'm2'))
    const typed = row('the outcome said-aloud is a word here'), none = row()
    expect([...rowsSaidInstead([said, typed, one, none, two, typed, three])].sort()).toEqual([one, two].sort())
    // The same words twice with no such record are two things that were said.
    expect(rowsSaidInstead([one, row(saidAloudNote('One.', 'b', 'm2'))]).size).toBe(0)
    // Its earlier row is not on this page.
    expect(rowsSaidInstead([two]).size).toBe(0)
  })

  it('an answer that is here twice, as the row and as the bubble not yet taken for it, does not leave itself out', () => {
    const one = row(saidAloudNote('One.', 'a', 'm1')), two = row(saidAloudNote('One. Two.', 'b', 'm2', 'm1'))
    expect([...rowsSaidInstead([one, two, row(two.text)])]).toEqual([one])
  })

  it('words that were said before are not taken for the ones never said, whatever stands between', () => {
    const said = row(saidAloudNote('Said.', 'a', 'm1')), unsaid = row(saidAloudNote('One.', 'b', 'm2')), both = row(saidAloudNote('One. Two.', 'c', 'm3', 'm2'))
    expect([...rowsSaidInstead([unsaid, said, both])]).toEqual([unsaid])
    expect(rowsSaidInstead([said, both]).size).toBe(0)
  })

  it('a row that holds more than such words stays', () => {
    const joined = row(`${saidAloudNote('One.', 'a', 'm1')}\n\nAnd what the person typed.`)
    expect(rowsSaidInstead([joined, row(saidAloudNote('One. Two.', 'b', 'm2', 'm1'))]).size).toBe(0)
  })
})
