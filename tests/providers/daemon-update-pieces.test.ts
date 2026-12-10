/**
 * The real piece store's name (daemon-update-pieces.ts), as a host's shell makes it: one dir per
 * user, which an upload counts as its own and so resumes from. The upload tests pass a store of
 * their own (tests/providers/daemon-update-delta.test.ts), so a change of this name that made every
 * piece upload start over would pass them; this file holds it.
 *
 * MACHINE SAFETY: one /bin/sh that only expands the name (no dir is made); the upload's host is a
 * stub that records what it was asked.
 */
import { spawnSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import { PIECE_STORE, sendPieces } from '../../src/providers/daemon-update-pieces.js'
import { STAGING } from '../../src/providers/daemon-update-staging.js'
import type { RemoteDaemonUpdateIo } from '../../src/providers/daemon-service-update.js'

const name = (c: string) => `p_${c.repeat(64)}`

describe('the piece store a host keeps across builds', () => {
  it('expands on the host to one dir per user, which no chunk-dir sweep matches and the upload resumes from', async () => {
    const made = spawnSync('/bin/sh', ['-c', `d=${PIECE_STORE}; printf '%s' "$d"`], { encoding: 'utf8' }).stdout
    expect(made).toBe(PIECE_STORE.replace('$(id -u)', String(process.getuid!())))
    expect(STAGING.test(made)).toBe(true)
    // A chunk dir's name is 24 hex after the prefix: the hourly sweep of other versions' chunk dirs leaves this one.
    expect(/^\/tmp\/open-walnut-update\.r[0-9a-f]{24}$/.test(made)).toBe(false)

    const lines: string[] = []
    const sent: Array<[string, string]> = []
    const io = {
      run: async (line: string) => { lines.push(line); return `DIR ${made}\nHAS ${name('a')}\n` },
      piece: async (_gz: Buffer, dir: string, piece: string) => { sent.push([dir, piece]); return true },
    } as unknown as RemoteDaemonUpdateIo
    const r = await sendPieces([{ name: name('a'), gz: Buffer.from('a') }, { name: name('b'), gz: Buffer.from('b') }], io)
    expect(r).toMatchObject({ chunkDir: made, resumable: true })
    // The held piece stays; only the other goes up, into the store.
    expect(sent).toEqual([[made, name('b')]])
    expect(lines[0]).toContain(`d=${PIECE_STORE};`)
  })

  it('a dir of another name (the store was another user\'s, a mktemp dir instead) is no store to resume from', async () => {
    const sent: string[] = []
    const io = {
      run: async (line: string) => (line.startsWith('rm -rf') ? '' : `DIR /tmp/open-walnut-update.Ab3dE5gH7j\nHAS ${name('a')}\n`),
      piece: async (_gz: Buffer, _dir: string, piece: string) => { sent.push(piece); return true },
    } as unknown as RemoteDaemonUpdateIo
    const r = await sendPieces([{ name: name('a'), gz: Buffer.from('a') }], io)
    expect(r.resumable).toBe(false)
    expect(sent).toEqual([name('a')])
  })
})
