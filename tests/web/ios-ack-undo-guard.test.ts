/**
 * The phone's Undo on a greyed card or box reads and writes what the server and the web do
 * (an acknowledged card or box can be put back, so a mistaken press is recoverable). The rules are ported to Swift
 * (ios-native/Walnut/Views/Org/OrgAckStayUndo.swift, OrgThreadsStore.swift `undo`,
 * ios-native/Walnut/API/WalnutAPIThreads.swift `unack`, `ackUndo`), so the words, the patch's shape,
 * the refusal's code and the record match are compared here, read from the sources, where a land runs it.
 *
 * Fails when:
 *  - "Undo" or "Too late to undo." drift between the web (stay-words.ts, thread-write-failure.tsx) and the phone;
 *  - the phone's `unack` body stops being `{ unack: { at, boxes } }` alone, or the server's target shape changes;
 *  - the refusal's code (`undo_gone`) differs between the server and the phone;
 *  - either side stops taking a press's record as the LAST `ackUndo` entry naming exactly the boxes it sent;
 *  - the phone stops reading the field the server sends (`ackUndo`, each `{ at, boxes }`).
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { UNDO_WORD } from '../../web/src/components/org/stay-words'

const root = path.resolve(import.meta.dirname, '../..')
const read = (p: string) => fs.readFileSync(path.join(root, p), 'utf8')
const UNDO = read('ios-native/Walnut/Views/Org/OrgAckStayUndo.swift')
const STORE = read('ios-native/Walnut/Views/Org/OrgThreadsStore.swift')
const API = read('ios-native/Walnut/API/WalnutAPIThreads.swift')
const SERVER = read('src/core/org/threads-store.ts')
const RECORDS = read('src/core/org/thread-ack-undo.ts')
const RECORD_TYPES = read('src/core/org/thread-mark-types.ts')
const WEB_HOOK = read('web/src/components/org/useAckStay.tsx')
const WEB_FAILURE = read('web/src/components/org/thread-write-failure.tsx')

describe('the phone takes back an Acknowledge as the web and the server do', () => {
  it('the same words', () => {
    expect(/static let undoWord = "([^"]+)"/.exec(UNDO)?.[1]).toBe(UNDO_WORD)
    const late = /export const TOO_LATE_WORDS = '([^']+)'/.exec(WEB_FAILURE)?.[1]
    expect(late).toBe('Too late to undo.')
    expect(/static let tooLateWords = "([^"]+)"/.exec(UNDO)?.[1]).toBe(late)
  })

  it('the same patch, alone, under the server\'s shape', () => {
    expect(API).toContain('case .unack(let at, let boxes): return ["unack": at.map { AnyEncodable(OrgThreadAckPress(at: $0, boxes: boxes)) } ?? AnyEncodable(["boxes": boxes])]')
    expect(API).toMatch(/struct OrgThreadAckPress: Codable, Equatable \{\s+let at: String\s+let boxes: \[String\]\s+\}/)
    expect(RECORD_TYPES).toMatch(/export interface AckUndoTarget \{ at\?: string; boxes\?: readonly string\[\];? /)
    expect(SERVER).toContain("if (Object.keys(others).length) throw new ThreadError('bad_input', 400, `unack goes alone")
  })

  it('the same refusal code', () => {
    expect(SERVER).toContain("throw new ThreadError('undo_gone', 409, UNDO_GONE)")
    expect(STORE).toContain('return code == "undo_gone"')
    expect(WEB_FAILURE).toContain("errorBodyCode(err.body) === 'undo_gone'")
  })

  it('a press\'s record is the last one naming exactly what it sent, on both sides', () => {
    expect(WEB_HOOK).toContain('const r = t?.ackUndo?.at(-1);')
    expect(WEB_HOOK).toContain('r.boxes.length === boxes.length && r.boxes.every((b) => boxes.includes(b))')
    expect(UNDO).toContain('guard let r = records.last, r.boxes.count == boxes.count, Set(r.boxes) == Set(boxes) else { return nil }')
  })

  it('the phone reads the field the server sends', () => {
    expect(RECORDS).toContain('const shown = inReach(t.ackUndo, now).map((r) => ({ at: r.at, boxes: r.boxes }) as AckUndo);')
    expect(API).toContain('var ackUndo: OrgThreadAckUndos? = nil')
  })
})
