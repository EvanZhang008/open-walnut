/**
 * A plugin's page shows a refused op's own words: the "Walnut API error (<code>): " opening an agent
 * reads is taken off, the code stays beside them (web/src/plugins/host-api.ts refusalInItsWords).
 * 2026-12-09: Rhythm's and notes-import's refusals gained their status and code, and their pages
 * show `message` as it is.
 */
import { describe, expect, it } from 'vitest'
import { refusalInItsWords } from '../../web/src/plugins/host-api'

describe('a refused plugin op reads in its own words on its page', () => {
  it('takes off the opening that names its own code, and keeps the code and status', () => {
    expect(refusalInItsWords({ ok: false, code: 'focus_running', status: 409, message: 'Walnut API error (focus_running): A focus block is already running.' }))
      .toEqual({ ok: false, code: 'focus_running', status: 409, message: 'A focus block is already running.' })
  })

  it('leaves an answer, a failure with no code and a server error as they are', () => {
    expect(refusalInItsWords({ ok: true, result: { message: 'Walnut API error (x): y' } })).toEqual({ ok: true, result: { message: 'Walnut API error (x): y' } })
    expect(refusalInItsWords({ ok: false, message: 'the pump did not start' })).toEqual({ ok: false, message: 'the pump did not start' })
    const disk = { ok: false as const, code: 'disk_full', status: 507, message: 'Walnut API error (507): the disk is full' }
    expect(refusalInItsWords(disk)).toEqual(disk)
  })
})
