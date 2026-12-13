/**
 * A long cwd's transcript is looked for first in the folders named like it, and every
 * pairing of a newer and an older Walnut server keeps finding it.
 *
 * Claude Code names the folder of a cwd whose encoded form is over 200 chars
 * `<encoded cwd cut to 200>-<hash>`, so its own path cannot be computed here. The reader
 * sends fs.find a `dirPrefix` (sessionFolderPrefix) with the session's cwd: a host that
 * knows it reads the root and the folders starting with it; a host that predates it
 * ignores it and walks every folder, the old answer. A host that knows it and finds
 * nothing there walks every folder too (a cwd the CLI named from another path).
 *
 * The host side is the real fs.find (createDaemonFsRead) over a temp tree; only the link
 * between the reader and it is a stand-in.
 *
 * MACHINE SAFETY: the tree is under a temp dir this file makes and removes.
 */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const wire = vi.hoisted(() => ({
  host: null as null | Record<string, (c: Record<string, unknown>) => Promise<{ ok: boolean; data?: Record<string, unknown>; error?: string }>>,
  older: false,
  finds: [] as Record<string, unknown>[],
}))

vi.mock('../../src/core/hosts/link.js', () => ({
  linkTarget: () => ({}),
  link: async () => ({
    send: async (cmd: string, args: Record<string, unknown>) => {
      if (cmd === 'fs.find') {
        wire.finds.push(args)
        // A host that predates dirPrefix never reads it.
        if (wire.older) { const { dirPrefix: _ignored, ...rest } = args; args = rest }
      }
      const answer = wire.host?.[cmd]
      if (!answer) return { ok: false, error: 'unexpected ' + cmd }
      const a = await answer({ cmd, ...args })
      return { ok: a.ok, ...(a.data ?? {}), ...(a.error ? { error: a.error } : {}) }
    },
  }),
}))
vi.mock('../../src/core/config-manager.js', () => ({ getConfig: async () => ({}) }))

import { createDaemonFsRead } from '../../src/providers/daemon-fs-read.js'
import { DaemonFileReader, type FindWalked } from '../../src/core/daemon-file-reader.js'
import { sessionFolderPrefix } from '../../src/core/session-file-reader.js'
import { sessionFolderPrefixCore } from '../../src/providers/session-changes-core.js'
import { resolveHistoryWindowPath } from '../../src/core/session-history.js'

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-find-prefix-')))
const home = path.join(tmp, 'home')
const projects = path.join(home, '.claude', 'projects')
const SID = '7a000000-0000-4000-8000-0000000000aa'
const LONG_CWD = '/work/' + 'a-rather-long-folder-name/'.repeat(10) + 'repo'
const PREFIX = LONG_CWD.replace(/[^a-zA-Z0-9]/g, '-').slice(0, 200) + '-'
const FOLDERS = 300
let hashedFile: string

beforeAll(() => {
  for (let i = 0; i < FOLDERS; i++) fs.mkdirSync(path.join(projects, `-work-p${i}`), { recursive: true })
  hashedFile = path.join(projects, PREFIX + 'z81kq0', `${SID}.jsonl`)
  fs.mkdirSync(path.dirname(hashedFile))
  fs.writeFileSync(hashedFile, '{"type":"user"}\n')
  wire.host = createDaemonFsRead({
    HOME_DIR: home, CLAUDE_CONFIG_HOME: path.join(home, '.claude'), CLAUDE_PROJECTS_DIRS: [projects], childUse: {} as never,
  }).answers as never
})
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }))
beforeEach(() => { wire.older = false; wire.finds = [] })

describe('sessionFolderPrefix', () => {
  it('is the encoded cwd cut to 200 chars and a dash, only for a cwd over the limit', () => {
    expect(sessionFolderPrefix(LONG_CWD)).toBe(PREFIX)
    expect(sessionFolderPrefix('/home/me/repo')).toBeUndefined()
    // Exactly 200 encoded chars is the plain name, no hash.
    expect(sessionFolderPrefix('/' + 'x'.repeat(199))).toBeUndefined()
    expect(sessionFolderPrefix('/' + 'x'.repeat(200))).toBe('-' + 'x'.repeat(199) + '-')
  })

  it('the host twin answers the same (session-changes-core.ts sessionFolderPrefixCore)', () => {
    for (const cwd of [LONG_CWD, '/home/me/repo', '/' + 'x'.repeat(199), '/' + 'x'.repeat(200), '/w/a b_c.d/' + 'q'.repeat(300)]) {
      expect(sessionFolderPrefixCore(cwd)).toBe(sessionFolderPrefix(cwd))
    }
  })
})

describe('findSessionPath with a long cwd', () => {
  it('newer host: reads the root and the one folder named like the cwd', async () => {
    const walked: FindWalked = { roots: 0 }
    expect(await new DaemonFileReader('devbox').findSessionPath(SID, 5_000, walked, LONG_CWD)).toBe(hashedFile)
    expect(wire.finds).toEqual([{ path: '~/.claude/projects', name: `${SID}.jsonl`, maxDepth: 1, dirPrefix: PREFIX }])
    expect(walked.dirs).toBe(2)
  })

  it('older host (ignores dirPrefix): the whole walk, the same answer', async () => {
    const walked: FindWalked = { roots: 0 }
    wire.older = true
    expect(await new DaemonFileReader('devbox').findSessionPath(SID, 5_000, walked, LONG_CWD)).toBe(hashedFile)
    expect(walked.dirs).toBe(FOLDERS + 2)
  })

  it('a short cwd or none sends no prefix (the whole walk, as before)', async () => {
    await new DaemonFileReader('devbox').findSessionPath(SID, 5_000, undefined, '/home/me/repo')
    await new DaemonFileReader('devbox').findSessionPath(SID)
    expect(wire.finds.map((f) => 'dirPrefix' in f)).toEqual([false, false])
  })

  it('a history read of the session (locateTranscript) sends its cwd', async () => {
    expect(await resolveHistoryWindowPath(SID, LONG_CWD, 'devbox', new DaemonFileReader('devbox'))).toBe(hashedFile)
    expect(wire.finds).toEqual([expect.objectContaining({ dirPrefix: PREFIX })])
  })
})
