/**
 * The phone reads threads_holding_ack as the server and the web do, so that every act a thread asks
 * of the user has a button on each of them. The rules are ported to Swift (ios-native/Walnut/Views/Org/
 * OrgHoldingAck.swift, OrgThreadEntries.swift readableWords/answerForHim), so the ids, the bare-words cut
 * and the recorded moment's key are compared here, read from the sources, where a land runs it.
 * The foot of a box is the one place the two differ: the web's says whether his words are answered yet
 * (boxFootOf), the phone's says its time alone. On the phone a Request is marked only as unread, as a
 * choice that waits, or as worked on (WIP), and the last one by the server's word, never by a rule of its own.
 *
 * Fails when:
 *  - the phone's experiment id is not the server's, or the switches it needs drift from the web's reader;
 *  - the server's or the phone's one rule (any words of the node, a part or holding words) changes on one side only;
 *  - the phone's BARE_HOLD_MAX differs from the server's;
 *  - the phone no longer reads `experimental_on` (the server's recorded moment) for the switch;
 *  - the web's foot loses its words ("Still working", "Still waiting", "No answer yet"), or the phone marks
 *    his words with one of them, or its foot reads more than the box's own times;
 *  - holding words with real words (heldForHisAct) stop being read only by his own act on one side,
 *    or the phone's fixed moment for it differs from the server's HELD_READ_BY_HIM_FROM;
 *  - the phone says again that he read something from how long the words are, or from when he wrote next.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { BARE_HOLD_MAX, HELD_READ_BY_HIM_FROM } from '../../src/core/org/thread-answer-facts.js'
import { NO_ANSWER_YET, STILL_WAITING, STILL_WORKING } from '../../src/core/org/thread-card-words.js'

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

  it('the one rule: any words of the node are words, on both sides', () => {
    const server = read('src/core/org/thread-answer-facts.ts')
    expect(server).toMatch(/holdingAckRead\(\) && hasNodeWords\(a\.text\)/)
    expect(server).toMatch(/if \(holdingAckRead\(\)\) return \(a\.part === true \|\| a\.interim === true\) && readableWords\(a\)/)
    expect(ENTRIES).toContain('a.interim != true || (OrgHoldingAck.inForce && hasNodeWords(a.text))')
    expect(ENTRIES).toContain('if OrgHoldingAck.inForce { return (a.part == true || a.interim == true) && readableWords(a) }')
  })

  it('the same cut for bare holding words', () => {
    expect(Number(/static let bareHoldMax = (\d+)/.exec(ENTRIES)?.[1])).toBe(BARE_HOLD_MAX)
  })

  it('the web\'s foot reads "No answer yet" only where no words of the node are', () => {
    expect(WEB_BOXES).toContain('holdingAckRead() && (hasNodeWords(held.text) || !!b.handedTo?.length)')
  })

  it('the phone\'s foot is a time alone, and no file of its Threads says whether his words are answered', () => {
    const org = path.join(root, 'ios-native/Walnut/Views/Org')
    const files = fs.readdirSync(org, { recursive: true }).map(String).filter((f) => f.endsWith('.swift'))
    expect(files).toContain('OrgThreadBoxViews.swift')
    for (const [name, words] of Object.entries({ STILL_WAITING, STILL_WORKING, NO_ANSWER_YET })) {
      expect(WEB_BOXES, `web boxFootOf ${name}`).toMatch(new RegExp(`\\b${name}\\b`))
      for (const f of files) {
        const code = fs.readFileSync(path.join(org, f), 'utf8').replace(/^\s*\/\/.*$/gm, '')
        expect(code.includes(`"${words}`), `${f} says "${words}"`).toBe(false)
      }
    }
    const foot = /static func foot\([\s\S]*?\n {4}\}\n/.exec(BOXES)?.[0] ?? ''
    expect(foot).toMatch(/^static func foot\(_ b: Box, clock: \(String\) -> String\) -> String \{/)
    expect(new Set([...foot.matchAll(/\bb\.(\w+)/g)].map((m) => m[1]))).toEqual(new Set(['at', 'before']))
    // WIP on a box is what the server says of its Request.
    expect(read('ios-native/Walnut/Views/Org/OrgThreadHeadings.swift')).toContain('var works: Bool { says == .wip || atWork == true }')
  })

  it('holding words with real words are read only by the user\'s own act, on both sides', () => {
    const server = read('src/core/org/thread-view.ts')
    expect(server).toContain('const hisActOnly = !!answer && heldForHisAct(answer);')
    expect(server).toContain('(hisActOnly ? read || ackedByHim || beforeAck || replaced : read || ackedByHim || marked || beforeAck || replaced || passed)')
    // The same on the phone: no answer is read by the time of his later words.
    expect(ENTRIES).toMatch(/OrgHoldingAck\.heldForHisAct\(answer\)\s*\? read \|\| ackedByHim \|\| beforeAck \|\| holdReplaced\(t, first\)\s*: read \|\| ackedByHim \|\| marked \|\| beforeAck \|\| holdReplaced\(t, first\) \|\| passed/)
    // A read mark reads words only from when he could first see them (seenFrom), on both sides.
    expect(server).toContain('m.readAt >= seenFrom(answer)')
    expect(ENTRIES).toContain('$0 >= seenFrom(answer)')
    expect(read('src/core/org/thread-answer-ack.ts')).toContain('const markAt = isInterim(x) ? seenFrom(x.answer) : at;')
    expect(ENTRIES).toContain('let answerAt = t.messages[i].answer.map(seenFrom) ?? s.at')
    expect(/static let readByHimFrom = "([^"]+)"/.exec(SWITCH)?.[1]).toBe(HELD_READ_BY_HIM_FROM)
    expect(SWITCH).toContain('static let readByHimID = "threads_held_read_by_him"')
    // The same cut and the same times: interim, in force, a hand-off or not a bare hold, not before the switch.
    // `news` is said of a reply, on the server alone: no stored answer carries it, so the phone has none to read.
    expect(read('src/core/org/thread-answer-facts.ts')).toContain("if (!a || a.interim !== true || !holdingAckRead() || (!a.news && a.handedTo === undefined && bareHold(a.text)) || heldBeforeSwitch(a)) return false;")
    expect(SWITCH).toContain('guard let a, a.interim == true, inForce, a.handedTo != nil || !OrgThreadEntries.bareHold(a.text), !heldBefore(a)')
  })

  it('read is what a record says, never an estimate of his reading, on both sides', () => {
    // One reading of a thread on the phone, the one ported from the server.
    expect(read('ios-native/Walnut/Views/Org/OrgThreadModel.swift')).toContain('static func exchanges(_ t: OrgThread) -> [Exchange] { OrgThreadEntries.exchanges(t) }')
    const org = path.join(root, 'ios-native/Walnut/Views/Org')
    const files = fs.readdirSync(org, { recursive: true }).map(String).filter((f) => f.endsWith('.swift'))
    expect(files).toContain('OrgThreadEntries.swift')
    for (const f of files) {
      expect(fs.readFileSync(path.join(org, f), 'utf8'), f).not.toMatch(/\b(readAfter|readMs|readMinMs|readCharsPerSecond|readsWhatCameBefore|reactionAt|summaryReadText)\b/)
    }
    // An answer or a first post read by a later message of his is the same estimate under another name.
    const rule = /static func exchanges\(_ t: OrgThread\)[\s\S]*?\n {4}\}\n/.exec(ENTRIES)?.[0] ?? ''
    expect(rule).toContain('isKnown = ')
    expect(rule).not.toMatch(/\$0\.at > |let later\b/)
  })
})
