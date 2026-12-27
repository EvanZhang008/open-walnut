/**
 * What the mock CLI streams of a reply adds up to the message it ends with, as the real CLI's deltas do
 * (tests/providers/mock-claude-turn-gates.mjs). 2026-12-27: the space after `[[gate]]` was left out, so the server read the whole
 * message as new words and the chat drew the reply twice for a moment.
 */
import { describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { wordPieces } from './mock-claude-turn-gates.mjs'

const MOCK = path.resolve(import.meta.dirname, 'mock-claude.mjs')
const SAID = 'The soil is ready.\n\nNext [[gate]] the second bed\ttakes  ten minutes more. '
interface Line { type: string; event?: { delta?: { type?: string; text?: string } }; message?: { content?: Array<{ type: string; text?: string }> } }

describe('the deltas of a mock reply', () => {
  it.each(['', ' ', ' the second bed', '\n\nNext line\n', 'one', 'two  words '])('of %j are that text', (text) => {
    expect(wordPieces(text).join('')).toBe(text)
  })

  it.each(['say', 'saymulti'])('stream-partial-%s: joined they are the message, a gate in it or not', (mode) => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'mock-pieces-'))
    try {
      const gate = path.join(home, 'g')
      fs.writeFileSync(gate, 'open')
      const words = `chunk-delay:1 stream-partial-${mode}:${Buffer.from(SAID).toString('base64url')} gate:${gate}`
      const out = execFileSync(process.execPath, [MOCK, '-p', '--output-format', 'stream-json', '--include-partial-messages', words], { env: { ...process.env, HOME: home }, encoding: 'utf8', timeout: 20_000 })
      const lines = out.split('\n').filter(Boolean).map((l) => JSON.parse(l) as Line)
      const streamed = lines.flatMap((l) => (l.event?.delta?.type === 'text_delta' ? [l.event.delta.text ?? ''] : [])).join('')
      const whole = lines.flatMap((l) => (l.type === 'assistant' ? (l.message?.content ?? []).flatMap((b) => (b.type === 'text' ? [b.text ?? ''] : [])) : [])).join('')
      expect(whole).toBe(SAID.replace('[[gate]]', ''))
      expect(streamed).toBe(whole)
    } finally { fs.rmSync(home, { recursive: true, force: true }) }
  })
})
