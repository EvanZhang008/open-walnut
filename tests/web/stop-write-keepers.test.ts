/**
 * What saves or hands on a write outlives the HTTP server: the routes answer writes until it has
 * closed, so stopServer drops a subscriber marked `keepsWrites` only after that close. Read from the
 * source, so a new member of the class fails here; the real stops: stop-keeps-writes.test.ts and
 * stop-keeps-writes-cloud.test.ts.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { bus } from '../../src/core/event-bus.js'
import { stripComments } from '../helpers/source-files.js'

const SRC = path.join(import.meta.dirname, '..', '..', 'src')
const server = stripComments(fs.readFileSync(path.join(SRC, 'web/server.ts'), 'utf8'))
const stop = server.slice(server.indexOf('export async function stopServer('))

/** Each `bus.subscribe(` call's own text. */
const subscriptions = (fs.readdirSync(SRC, { recursive: true }) as string[]).filter((f) => f.endsWith('.ts')).flatMap((rel) => {
  const text = stripComments(fs.readFileSync(path.join(SRC, rel), 'utf8'))
  return [...text.matchAll(/\bbus\.subscribe\(/g)].map((m) => {
    let depth = 0
    let end = m.index! + m[0].length - 1
    for (; end < text.length; end++) { if (text[end] === '(') depth++; else if (text[end] === ')' && --depth === 0) break }
    return { rel, call: text.slice(m.index!, end) }
  })
})
const keeps = (s: { call: string }) => /keepsWrites:\s*true/.test(s.call)

describe('a subscriber that keeps a write goes only after the HTTP close', () => {
  it('a subscriber that hands a task write to another server is marked', () => {
    const hands = subscriptions.filter((s) => /\bdispatchTaskOp\(/.test(s.call))
    expect(hands.length).toBeGreaterThan(0)
    expect(hands.filter((s) => !keeps(s)).map((s) => s.rel)).toEqual([])
  })

  it('stopServer drops the marked ones after the HTTP close, and none of them by name before', () => {
    expect(subscriptions.filter(keeps).map((s) => s.rel).sort(), 'a new one: see that stopServer does not stop it earlier, then name it here')
      .toEqual(['core/boards/board-store.ts', 'web/server.ts'])
    const close = stop.indexOf("await shutdownStep('http close'")
    expect(close).toBeGreaterThan(0)
    expect(stop.match(/bus\.dropWriteKeepers\(\)/g)).toHaveLength(1)
    expect(stop.indexOf('bus.dropWriteKeepers()')).toBeGreaterThan(close)
    expect(stop).not.toMatch(/unsubscribe\('(?:task-outbox|board-store)'\)|stopBoardStore\(/)
    expect(stop.indexOf('uninstallCompanionNotes()'), 'what a note save still reads').toBeGreaterThan(close)
  })

  it('the bus keeps a marked subscriber until dropWriteKeepers, and that takes no other', () => {
    const heard: string[] = []
    bus.subscribe('test-keeper', () => { heard.push('keeper') }, { global: true, keepsWrites: true })
    bus.subscribe('test-other', () => { heard.push('other') }, { global: true })
    bus.emit('task:deleted', {}, [])
    bus.dropWriteKeepers()
    bus.emit('task:deleted', {}, [])
    bus.unsubscribe('test-other')
    expect(heard).toEqual(['keeper', 'other', 'other'])
  })
})
