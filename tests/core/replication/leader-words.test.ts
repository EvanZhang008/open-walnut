/**
 * What a host replica and its console call the leader (src/core/replication/leader-words.ts): the
 * leader's config copy names its machine only when it is not a Mac (`leader_machine`), and then
 * every "your Mac" a replica answers with, or its console shows, says "Walnut's leader". A Mac
 * that leads (and an older leader, which sends no row) keeps today's words, byte for byte.
 */
import { describe, it, expect, afterEach } from 'vitest'
import express from 'express'
import type { AddressInfo } from 'node:net'
import { leaderOnMacOf, leaderWordsFor, leaderWordsInBody } from '../../../src/core/replication/leader-words.js'
import { NEEDS_LEADER_MESSAGE, NeedsLeaderError, leaderOnMac, needsLeaderBody, noteLeaderMachine } from '../../../src/core/replication/needs-leader.js'
import { configCopyRows } from '../../../src/core/replication/config-allowlist.js'
import { leaderNameOf } from '../../../src/core/replication/kinds/config.js'
import { COPY_ONLY_CONFIG_KEYS } from '../../../src/core/replication/copy-only-keys.js'
import { leaderWordsAnswers } from '../../../src/replica/leader-words-answers.js'

afterEach(() => noteLeaderMachine(undefined))

describe('the leader\'s machine, as its config copy says it', () => {
  it('a Mac unless the copy names another platform', () => {
    expect(leaderOnMacOf(undefined)).toBe(true)
    expect(leaderOnMacOf({ platform: 'darwin' })).toBe(true)
    expect(leaderOnMacOf({ platform: '' })).toBe(true)
    expect(leaderOnMacOf({ platform: 7 })).toBe(true)
    expect(leaderOnMacOf({ platform: 'linux' })).toBe(false)
  })

  it('the leader sends the row only where it is not a Mac, never from its own config.yaml', () => {
    const linux = configCopyRows({ leader_machine: { platform: 'forged' } }, { platform: 'linux' }).rows.find((r) => r.key === 'leader_machine')
    expect(linux?.value).toEqual({ platform: 'linux' })
    expect(configCopyRows({ leader_machine: { platform: 'linux' } }, { platform: 'darwin' }).rows.find((r) => r.key === 'leader_machine')).toBeUndefined()
    expect(COPY_ONLY_CONFIG_KEYS).toContain('leader_machine')
  })
})

describe('the leader machine\'s name after a switch (leader_name)', () => {
  const nameRow = (config: Record<string, unknown>, leaderName?: string | null) =>
    configCopyRows(config, { platform: 'linux', ...(leaderName === undefined ? {} : { leaderName }) }).rows.find((r) => r.key === 'leader_name')?.value

  it('the copy says the name the leader gives it (its own host row\'s, kinds/config.ts leaderNameOf), never one from config.yaml', () => {
    expect(nameRow({}, 'Alpha box')).toBe('Alpha box')
    expect(COPY_ONLY_CONFIG_KEYS).toContain('leader_name')
    // No name (a Mac leading as always, the experiment off): no row at all, so an older replica sees nothing new.
    expect(nameRow({})).toBeUndefined()
    expect(nameRow({}, null)).toBeUndefined()
    expect(nameRow({ leader_name: 'Forged' })).toBeUndefined()
  })

  it('with the experiment off the leader names none, and the switch\'s code is never loaded for it', async () => {
    expect(await leaderNameOf({ hosts: { 'alpha-box': { label: 'Alpha box' } } })).toBeNull()
    expect(await leaderNameOf({ experimental: { switchable_leader: false }, hosts: { 'alpha-box': { label: 'Alpha box' } } })).toBeNull()
  })
})

describe('the words', () => {
  it('a Mac that leads: every sentence as it is', () => {
    const text = 'This needs your Mac, which is not answering right now.'
    expect(leaderWordsFor(text, true)).toBe(text)
    noteLeaderMachine({ platform: 'darwin' })
    expect(needsLeaderBody('x').error.message).toBe(NEEDS_LEADER_MESSAGE)
    expect(new NeedsLeaderError('x').message).toBe(NEEDS_LEADER_MESSAGE)
  })

  it('a leader that is not a Mac: "Walnut\'s leader", "the leader", and never the Mac app', () => {
    expect(leaderWordsFor('This needs your Mac, which is not answering right now.', false)).toBe('This needs Walnut\'s leader, which is not answering right now.')
    expect(leaderWordsFor('Your Mac just came back; try again in a few seconds.', false)).toBe('Walnut\'s leader just came back; try again in a few seconds.')
    expect(leaderWordsFor('it updates on your Mac\'s next connect', false)).toBe('it updates on the leader\'s next connect')
    expect(leaderWordsFor('Your Mac\'s copy is newer.', false)).toBe('The leader\'s copy is newer.')
    expect(leaderWordsFor('Install it from the Mac App Store on the Mac mini', false)).toBe('Install it from the Mac App Store on the Mac mini')
    expect(leaderWordsFor('writes are kept and reach the Mac when it is back', false)).toBe('writes are kept and reach the leader when it is back')
    expect(leaderWordsFor('The Mac app never acts on it', false)).toBe('The Mac app never acts on it')
    expect(leaderWordsFor('Runs on macOS; Machine Mac', false)).toBe('Runs on macOS; Machine Mac')
  })

  it('the replica\'s own refusals take the words of its leader', () => {
    noteLeaderMachine({ platform: 'linux' })
    expect(leaderOnMac()).toBe(false)
    expect(needsLeaderBody('kind_not_copied').error.message).toBe('This needs Walnut\'s leader, which is not answering right now.')
    expect(new NeedsLeaderError('config_writes_need_mac', 'Changing settings needs your Mac.').message).toBe('Changing settings needs Walnut\'s leader.')
  })

  it('an answer body: Walnut\'s words in an error, a partial read\'s note; never a 200\'s data', () => {
    const err = leaderWordsInBody(503, { error: { code: 'needs_leader', why: 'x', message: 'Plugins run on your Mac.', hint: 'Wait for your Mac.' } }, false)
    expect(err).toEqual({ error: { code: 'needs_leader', why: 'x', message: 'Plugins run on Walnut\'s leader.', hint: 'Wait for Walnut\'s leader.' } })
    expect(leaderWordsInBody(401, { error: 'Pair this device on your Mac', code: 'not_paired' }, false).error).toBe('Pair this device on Walnut\'s leader')
    const task = { id: 't1', title: 'Fix your Mac', message: 'note on your Mac', partial: { why: 'not_kept_here', message: 'Some notes are kept only on your Mac.' }, visibility_note: 'Your Mac is away.' }
    const read = leaderWordsInBody(200, task, false)
    expect(read).toEqual({ ...task, partial: { why: 'not_kept_here', message: 'Some notes are kept only on Walnut\'s leader.' }, visibility_note: 'Walnut\'s leader is away.' })
    // A Mac that leads, or nothing to change: the same object back.
    expect(leaderWordsInBody(503, task, true)).toBe(task)
    const plain = { error: { code: 'other', message: 'Nothing about a machine.' } }
    expect(leaderWordsInBody(503, plain, false)).toBe(plain)
    expect(leaderWordsInBody(503, ['your Mac'], false)).toEqual(['your Mac'])
  })

  it('every JSON answer the replica\'s app makes passes the rewrite', async () => {
    const app = express()
    app.use(leaderWordsAnswers)
    app.get('/away', (_req, res) => { res.status(503).json(needsLeaderBody('plugins_need_mac', 'Plugins run on your Mac.')) })
    app.get('/raw', (_req, res) => { res.status(409).json({ error: { code: 'refused', message: 'Your Mac decides this.' } }) })
    const server = app.listen(0)
    try {
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
      noteLeaderMachine({ platform: 'darwin' })
      expect((await (await fetch(`${base}/raw`)).json()).error.message).toBe('Your Mac decides this.')
      noteLeaderMachine({ platform: 'linux' })
      expect((await (await fetch(`${base}/raw`)).json()).error.message).toBe('Walnut\'s leader decides this.')
      expect((await (await fetch(`${base}/away`)).json()).error.message).toBe('Plugins run on Walnut\'s leader.')
    } finally {
      server.close()
    }
  })
})
