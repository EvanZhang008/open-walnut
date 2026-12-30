/**
 * Four long working chats of 468 message rows each, for the walks of a reading place through a load of
 * the page (place-kept-while-rows-come.spec.ts). Heavy turns (heavy-page-fixture.ts) with more steps, so a
 * chat draws its rows in many steps; every answer carries cards, which fill after they are drawn; and
 * the answer of PLACE_PICTURE_TURN shows a picture. PURE data beside that picture, all invented.
 */
import fs from 'node:fs'
import path from 'node:path'
import { deflateSync } from 'node:zlib'
import { buildHeavySession } from './heavy-page-fixture'
import type { ThreadsFixtureSession } from './threads-fixture'

export const PLACE_CHATS = ['pw-place-chat-1-session', 'pw-place-chat-2-session', 'pw-place-chat-3-session', 'pw-place-chat-4-session'] as const
export const PLACE_TURNS = 13
/** The turn whose answer shows a picture after its first paragraph (never a fifth one: those are threads, folded). */
export const PLACE_PICTURE_TURN = 10
const PICTURE = '/tmp/walnut-place-chats/shot-1.png'
const STEPS = 14
const DELIVERIES = 3
/** Lines a turn: the ask, words + call + result a step, the answer, two a delivery. */
const LINES = 1 + STEPS * 3 + 1 + DELIVERIES * 2
const ANSWER = 1 + STEPS * 3

/** The transcript id of a turn's ask, or of its answer. */
export function placeRow(chat: number, turn: number, which: 'ask' | 'answer'): string {
  return `0e5fb${chat}${(which === 'ask' ? 0 : ANSWER).toString(16).padStart(2, '0')}-0000-4aaa-8bbb-${String(turn).padStart(12, '0')}`
}
/** Message rows from that one to the end (a call's result joins its call's row). */
export const rowsToEnd = (turn: number, which: 'ask' | 'answer'): number => (PLACE_TURNS - turn) * (LINES - STEPS) - (which === 'ask' ? 0 : 1 + STEPS * 2)

export function placeChats(nowMs: number): ThreadsFixtureSession[] {
  writePicture()
  return PLACE_CHATS.map((id, i) => {
    const chat = buildHeavySession(id, `0e5fb${i}`, nowMs, STEPS, DELIVERIES)
    const rows = chat.rows.slice(0, PLACE_TURNS * LINES)
    const ids = new Set(rows.map((r) => r.uuid))
    for (const r of rows) {
      if (r.role !== 'assistant' || !r.text?.startsWith('## What changed')) continue
      if (r.uuid === placeRow(i, PLACE_PICTURE_TURN, 'answer')) r.text = r.text.replace('\n\n- ', `\n\n![shot](${PICTURE})\n\n- `)
      r.text = `<walnut-card open="th-00000000f0b1"/>\n${r.text}\n<walnut-card thread="th-00000000f0b1" state="working"/>\n<walnut-about tasks="m0000a01-0001"/>`
    }
    return { ...chat, title: `Place chat ${i + 1}`, rows, threadAnchors: chat.threadAnchors.filter((a) => ids.has(a.msgId)), threadMeta: chat.threadMeta.filter((m) => ids.has(m.headId)) }
  })
}

/** A plain grey PNG, 400 x 260. */
function writePicture(): void {
  const [w, h] = [400, 260]
  const crc = (b: Buffer) => { let c = 0xffffffff; for (const x of b) { c ^= x; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1 } return (c ^ 0xffffffff) >>> 0 }
  const chunk = (type: string, data: Buffer) => { const body = Buffer.concat([Buffer.from(type), data]); const out = Buffer.alloc(body.length + 8); out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE(crc(body), body.length + 4); return out }
  const head = Buffer.alloc(13); head.writeUInt32BE(w, 0); head.writeUInt32BE(h, 4); head[8] = 8
  fs.mkdirSync(path.dirname(PICTURE), { recursive: true })
  fs.writeFileSync(PICTURE, Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', deflateSync(Buffer.alloc((w + 1) * h, 150))), chunk('IEND', Buffer.alloc(0))]))
}
