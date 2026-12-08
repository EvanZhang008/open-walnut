/**
 * The phone reads threads_holding_ack as the server and the web do (2026-12-08, the user: whatever
 * he is asked to do has a button). The rules are ported to Swift (ios-native/Walnut/Views/Org/
 * OrgHoldingAck.swift, OrgThreadEntries.swift readableWords/answerForHim, OrgThreadBoxes.swift foot),
 * so the ids, the bare-words cut, the recorded moment's key and the foot's words are compared here,
 * read from the sources, where a land runs it.
 *
 * Fails when:
 *  - the phone's experiment id is not the server's, or the switches it needs drift from the web's reader;
 *  - the phone's BARE_HOLD_MAX differs from the server's;
 *  - the phone no longer reads `experimental_on` (the server's recorded moment) for the switch;
 *  - the foot's words ("Still working", "Still waiting", "No answer yet") drift from the web's boxFootOf.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { BARE_HOLD_MAX } from '../../src/core/org/thread-answer-facts.js'

const root = path.resolve(import.meta.dirname, '../..')
const read = (p: string) => fs.readFileSync(path.join(root, p), 'utf8')
const SWITCH = read('ios-native/Walnut/Views/Org/OrgHoldingAck.swift')
const ENTRIES = read('ios-native/Walnut/Views/Org/OrgThreadEntries.swift')
const BOXES = read('ios-native/Walnut/Views/Org/OrgThreadBoxes.swift')
const WEB_BOXES = read('web/src/components/org/thread-card-boxes-model.ts')

describe('the phone reads threads_holding_ack as the server does', () => {
  it('the same experiment, in force with the same switches and the server\'s recorded moment', () => {
    const id = /static let experimentID = "([^"]+)"/.exec(SWITCH)?.[1]
    expect(id).toBe('threads_holding_ack')
    expect(read('src/core/experimental.ts')).toContain(`id: '${id}'`)
    // The web's reader: the switch, the boxes, the reply as the card, and the recorded moment.
    const web = read('web/src/components/org/holding-ack-switch.ts')
    expect(web).toMatch(/experimentalOn\('threads_holding_ack'\) && experimentalOn\('threads_card_boxes'\) && replyIsCardWith/)
    expect(web).toContain("experimentOnAt('threads_holding_ack')")
    expect(SWITCH).toMatch(/isOn\(experimentID\), OrgThreadBoxes\.inForce\(isOn\), let at = onAt\[experimentID\]/)
    expect(read('ios-native/Walnut/API/ModelsWave2.swift')).toContain('case experimentalOn = "experimental_on"')
  })

  it('the same cut for bare holding words', () => {
    expect(Number(/static let bareHoldMax = (\d+)/.exec(ENTRIES)?.[1])).toBe(BARE_HOLD_MAX)
  })

  it('the foot says what the web\'s boxFootOf says', () => {
    for (const words of ['Still waiting', 'Still working', 'No answer yet']) {
      expect(WEB_BOXES, `web boxFootOf "${words}"`).toContain(words)
      expect(BOXES, `phone foot "${words}"`).toContain(`"${words}"`)
    }
  })
})
