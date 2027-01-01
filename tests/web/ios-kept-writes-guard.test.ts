/**
 * Guard: every write of a thread card on the phone is on disk before it goes, and stays there until the server answers it
 * (ios-native/Walnut/Stores/KeptWrites.swift; the web's twin is web/src/api/kept-writes.ts).
 *
 * WHY. Presses made with the Mac out of reach waited in the app's memory; iOS ending the app would have
 * lost them, though the cards showed them as done. One rule covers them all: a write goes through `KeptWrites.carry`, which keeps it, sends it
 * again under one op id, and lets go of it at the answer. A new call that writes a thread from anywhere else fails here.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const APP = path.resolve(__dirname, '../../ios-native/Walnut')
const STORE = 'Views/Org/OrgThreadsStore.swift'
const ACK = 'Views/Org/OrgDecisionAck.swift'
/** The API calls that change a thread or carry words of its card. */
const WRITES = ['editOrgThread', 'undoThreadChange', 'sendThreadFollowUp', 'answerBoardChoice', 'announceThreadFollowUp']

function swift(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name)
    return e.isDirectory() ? swift(p) : e.name.endsWith('.swift') ? [p] : []
  })
}
/** The source without its comments. */
const code = (src: string): string => src.replace(/^\s*\/\/.*$/gm, '')
const read = (rel: string): string => code(fs.readFileSync(path.join(APP, rel), 'utf8'))
/** The body of the function whose head holds `head`, to its closing brace. */
function body(src: string, head: string): string {
  const at = src.indexOf(head)
  expect(at, `no ${head}`).toBeGreaterThan(-1)
  const indent = /[^\n]*$/.exec(src.slice(0, at))![0].match(/^ */)![0]
  return src.slice(at, src.indexOf(`\n${indent}}\n`, at))
}

describe('the phone keeps every write of a thread card on disk until it is answered', () => {
  it('the calls that write a thread are made by the store and by what it sends for a letter or a Board, nowhere else', () => {
    const found = new Map<string, number>()
    for (const file of swift(APP)) {
      const rel = path.relative(APP, file)
      if (/^(API|Demo)\//.test(rel)) continue
      const src = code(fs.readFileSync(file, 'utf8'))
      for (const fn of WRITES) {
        const n = src.split(`.${fn}(`).length - 1
        if (n) found.set(`${fn} ${rel}`, n)
      }
      const held = src.split('OrgThreadHeld.send(').length - 1
      if (held) found.set(`OrgThreadHeld.send ${rel}`, held)
    }
    expect(Object.fromEntries(found), 'a new way to write a thread: send it through KeptWrites.carry, then count it here').toEqual({
      // The store's own `write` (called by carryEdit), and a watched thread of a task below.
      [`editOrgThread ${STORE}`]: 2,
      [`undoThreadChange ${STORE}`]: 1,
      [`sendThreadFollowUp ${STORE}`]: 1,
      [`announceThreadFollowUp ${STORE}`]: 1,
      [`OrgThreadHeld.send ${STORE}`]: 1,
      // An Acknowledge pressed on a letter's page or a task's card (`OrgDecisionAck.post`).
      [`OrgThreadHeld.send ${ACK}`]: 1,
      'answerBoardChoice Views/Org/OrgThreadHeld.swift': 1,
    })
  })

  it('each of them is one try of a kept write', () => {
    const src = read(STORE)
    // `write` and `takeBack` are the store's names for the two calls: used only inside a carry.
    const edit = body(src, 'func carryEdit(')
    expect(edit).toMatch(/try await carry\(w[\s\S]*try await write\(w\.thread, edit\)/)
    expect(src).toMatch(/try await carryEdit\(w, resumed: false, sends: \{ try await WalnutAPI\(\)\.editOrgThread\(/)
    expect(src.split('await write(').length - 1, 'an edit sent past carryEdit').toBe(1 + 1) // and the test seam's own wrapper
    expect(body(src, 'func carried(undo w')).toMatch(/try await carry\(w[\s\S]*try await self\.takeBack\(/)
    expect(src.split('await self.takeBack(').length - 1).toBe(1)
    const words = body(src, 'func carried(_ w: KeptWrites.Write, _ words')
    expect(words).toMatch(/try await carry\(w[\s\S]*try await posts\(/)
    expect(src.split('await posts(').length - 1).toBe(1)
    expect(src.split('await fileInChat(').length - 1).toBe(1)
    // The store reaches the network for a kept write by the one loop.
    expect(body(src, 'func carry<T')).toContain('KeptWrites.carry(w')
  })

  it('a write is on disk before its first try, and leaves the disk only once it is answered', () => {
    const src = read('Stores/KeptWrites.swift')
    expect(body(src, 'static func keep('), 'a newer press and the older one it takes the place of are one write').toMatch(/store\(all\.filter \{[^\n]*old\.contains[^\n]* \+ \[l\]\)[\s\S]*drop\(one\)[\s\S]*return w/)
    const carry = body(src, 'static func carry<')
    expect(carry).toMatch(/defer \{[^\n]*letsGo \{ ends\(w, answered: answered\) \}/)
    expect(carry, 'what is refused is put back before it leaves the disk').toMatch(/if stands\(\) \{ letsGo = await refused\(error\) \}/)
    expect(body(src, 'private static func ends('), 'an older press stays on disk while the newer one is not there').toMatch(/unkept\.contains\(k\)[\s\S]*guard newest\[k\] == w\.id \|\| answered else/)
    expect(carry, 'what the disk did not take is his again at once').toMatch(/if said != \.final, !isKept\(w\.id\) \{ throw error \}/)
    expect(carry.indexOf('trying.withValue(one)'), 'every try names the op id').toBeGreaterThan(-1)
    expect(read('API/WalnutAPI.swift')).toMatch(/if method != "GET", let opId = kept\.opId \{ request\.setValue\(opId, forHTTPHeaderField: "x-walnut-op-id"\)/)
  })

  it('a write goes only to the pairing it was made on, and Disconnect wipes it while the key is there', () => {
    // The key the request carries is the one it is held to, whatever its method.
    expect(body(read('API/WalnutAPI.swift'), 'func sendAbsolute<')).toMatch(/authorizeForWalnut\(token: token\)[\s\S]*if let kept = KeptWrites\.trying \{\s*guard kept\.pairing == \.of\(token\) else \{ throw/)
    // Nothing made for a try is sent past that.
    expect(read(STORE)).not.toContain('trying.withValue(nil)')
    expect(body(read('Stores/ConnectionStore.swift'), 'func disconnect(')).toMatch(/KeptWrites\.unpaired\(\)\s*AppConfig\.clear\(\)/)
    expect(read('App/WalnutApp.swift'), 'a wipe that failed is tried again at the next start').toContain('KeptWrites.sweep()')
  })

  it('a list on disk that cannot be read is never taken for an empty one', () => {
    const src = read('Stores/KeptWrites.swift')
    expect(src).not.toMatch(/DurableStore\.load\(\[String\]\.self/)
    expect(body(src, 'private static func lines()')).toMatch(/case \.unreadable: return DurableStore\.move\(key: storeKey, to: [^\n]*asidePrefix[^\n]*\? \[\] : nil/)
  })

  it('an Acknowledge of a decision is on disk from the press, and every screen sends it by the one loop', () => {
    const src = read(ACK)
    const press = body(src, 'func press(_ key: String, _ press: Press)')
    expect(press, 'kept before its time to take it back begins').toMatch(/KeptWrites\.keep\([^\n]*held: true\)[\s\S]*timers\[key\] =/)
    expect(body(src, 'func undo(_ key: String)'), 'taken back, it leaves the disk').toContain('KeptWrites.drop(w.id)')
    expect(body(src, 'private func go('), 'nothing goes that was taken back').toMatch(/if KeptWrites\.release\(w\) \{[\s\S]*await press\.send\(w\)/)
    const carry = body(src, 'func carry<T')
    expect(carry, 'one that waited reads the decision before it goes').toMatch(/KeptWrites\.carry\(w[\s\S]*if waited \{[\s\S]*try await reads\(w, pressed\)[\s\S]*guard now == pressed\.on else \{ throw[\s\S]*try await attempt\(\)/)
    expect(body(src, 'func send(_ w: KeptWrites.Write')).toMatch(/try await carry\(w[\s\S]*try await post\(/)
    expect(src.split('OrgDecisionAck.post(').length - 1, 'a try past send').toBe(1) // the seam's own default
    expect(body(read(STORE), 'func carry<T')).toMatch(/w\.words\?\.ack != nil \{\s*return try await OrgDecisionAcks\.shared\.carry\(w/)

    // Its words, where they are built to go or read as gone. A new place: press it by OrgDecisionAcks, then count it here.
    const found = new Map<string, number>()
    const carries: string[] = []
    for (const file of swift(APP)) {
      const rel = path.relative(APP, file)
      const one = code(fs.readFileSync(file, 'utf8'))
      const n = one.split('OrgDecisionAck.text').length - 1
      if (n) found.set(rel, n)
      if (one.includes('KeptWrites.carry(')) carries.push(rel)
    }
    expect(Object.fromEntries(found)).toEqual({
      // `ackPress`: the message, and the letter's or the Board's.
      [STORE]: 2,
      'Views/Org/OrgThreadsSends.swift': 1,
      'Views/Sessions/ChatCardsModel.swift': 1,
      'Views/Inbox/LetterReaderView.swift': 2,
      // `ackWords`: a letter, a Board, a session (framed, or as it is); and the mark once it got there.
      'Views/Tasks/ActionNeededView.swift': 5,
    })
    expect(carries.sort()).toEqual([ACK, STORE])
  })

  it('what the Card view sends, and a choice on any card, is kept from the press, by the same one hold and the same one loop', () => {
    const page = read('Views/Org/OrgCardPage.swift')
    const holds = body(read('Views/Org/OrgHeldSend.swift'), 'func hold(')
    expect(holds, 'pressed with what is kept of it').toMatch(/Press\([^\n]*words: \{[^\n]*makes\(/)
    expect(holds, 'what is made of a recording is kept as soon as it is words').toMatch(/press\.made = [\s\S]*return \.init\(words: h\.makes\(/)
    expect(holds, 'what he wrote leaves its field only once it is on disk').toMatch(/press\.kept = \{[^\n]*leaves\(\)/)
    expect(body(page, 'func holds(')).toContain('acks.hold(')
    expect(body(read('Views/Org/OrgThreadsLight.swift'), 'private func lightPick(')).toContain('OrgDecisionAcks.shared.hold(OrgHeldSend(')
    expect(body(read('Views/Sessions/ChatCardHold.swift'), 'func holds(')).toContain('acks.hold(OrgHeldSend(')
    expect(body(page, 'func cardSend('), 'the kept words go, to what he pressed on').toMatch(/words\.text[\s\S]*words\.text/)
    const src = read(STORE)
    expect(body(src, 'private func followUpSent('), 'the send takes the kept write over').toMatch(/if let w = OrgDecisionAcks\.shared\.going\([\s\S]*KeptWrites\.keep\(/)
    expect(body(src, 'func carried(_ w: KeptWrites.Write, _ words'), 'a late one goes only while that stands as he saw it').toMatch(/if late, let card = words\.card \{[\s\S]*card\.stands\(on: now\)/)
  })

  it('what an ended run left goes on at launch and each time the app is in front', () => {
    const setup = read('Talk/TalkSetupView.swift')
    expect(body(setup, 'func sendWhatWaits()')).toContain('OrgThreadsStore.resumeKept()')
    expect(setup.match(/^\s+sendWhatWaits\(\)$/gm)).toHaveLength(2)
    expect(body(read(STORE), 'static func resumeKept()')).toMatch(/KeptWrites\.left\(\)[\s\S]*OrgDecisionAcks\.shared\.resume\(w\)[\s\S]*forNode\(w\.node\)\.resume\(w\)/)
  })

  it('every card says that something on them is not saved yet', () => {
    for (const card of ['Views/Org/OrgThreadsView.swift', 'Views/Org/OrgLightCardView.swift']) {
      expect(read(card), card).toContain('if keptHere { OrgKeptHereLine()')
      expect(read(card), `${card}: words that were not taken and have no field to go back to`).toContain('OrgBackLines(node: nodeTaskId')
    }
    expect(read('Views/Org/OrgThreadsView.swift')).toContain('keptHere: store.waiting[t.id] != nil')
    // The card in the chat: at its own foot, for each press and for words this phone still holds.
    const chat = read('Views/Sessions/ChatCardsModel.swift')
    for (const call of ['threads.edit(', 'threads.undo(']) expect(chat.slice(chat.indexOf(call)).split('\n')[0], call).toContain('waits: keptHere(')
    expect(chat.match(/later: \{ \[weak self\] in self\?\.keptSettled\(/g)).toHaveLength(2)
  })
})
