/** The replies a fixture writes for the mock CLI's turns (mock-claude-scripted.mjs): each said once, in order, by what the CLI was handed. */
import { afterEach, beforeEach, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { NOTHING_TO_SAY, scriptedReply } from './mock-claude-scripted.mjs'

const SID = 'garden-session'
let root = ''
const write = (n: number, reply: object) => fs.writeFileSync(path.join(root, SID, `${n}.json`), JSON.stringify(reply))

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'mock-script-'))
  fs.mkdirSync(path.join(root, SID))
})
afterEach(() => fs.rmSync(root, { recursive: true, force: true }))

it('says the first reply left whose words were handed over, once', () => {
  write(2, { when: 'hedge', say: 'Cut it in March.' })
  write(10, { say: 'Anything else?' })
  write(1, { when: 'pond', say: 'The pond is full.', gate: '/tmp/x' })
  expect(scriptedReply(SID, 'When do I cut the hedge?', root)?.say).toBe('Cut it in March.')
  expect(scriptedReply(SID, 'The hedge again', root)?.say).toBe('Anything else?')
  expect(scriptedReply(SID, 'How is the pond?', root)).toMatchObject({ say: 'The pond is full.', gate: '/tmp/x' })
  expect(scriptedReply(SID, 'How is the pond?', root)?.say).toBe(NOTHING_TO_SAY)
  expect(fs.readFileSync(path.join(root, SID, 'heard.jsonl'), 'utf8').trim().split('\n')).toHaveLength(4)
})

it('leaves a session with no script, and a run with none, to the other modes', () => {
  expect(scriptedReply('another-session', 'Hello', root)).toBeNull()
  expect(scriptedReply(SID, 'Hello', undefined)).toBeNull()
})
