/**
 * A bridge socket's error never carries the machine token into a log (2026-12-25: Bun's words for a
 * link that broke name the whole dialed url, and the close line of each of a day's drops held it).
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { bridgeErrorText } from '../../src/providers/daemon-core.js'

describe('bridgeErrorText', () => {
  it('says what broke, the query cut', () => {
    const said = bridgeErrorText("WebSocket connection to 'wss://box.example.com/bridge?token=abc123&x=1' failed: TLS handshake failed")
    expect(said).toBe("WebSocket connection to 'wss://box.example.com/bridge?(cut)' failed: TLS handshake failed")
  })
  it('no words: the event\'s type, else error', () => {
    expect(bridgeErrorText('', 'close')).toBe('close')
    expect(bridgeErrorText(undefined)).toBe('error')
  })
  it('the dial writes no socket error past it', () => {
    const src = readFileSync(path.join(__dirname, '../../src/providers/daemon-cloud-bridge-dial.ts'), 'utf8')
    const written = [...src.matchAll(/link\.lastError = (.+)/g)].map((m) => m[1]!)
    expect(written.filter((w) => !/^(null|'[^']*')$/.test(w) && !w.startsWith('bridgeErrorText('))).toEqual([])
  })
})
