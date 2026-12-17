/**
 * The team panel of a session whose transcript is not in the folder its cwd names.
 *
 * Claude Code names the folder of a cwd whose encoded form is over 200 chars
 * `<encoded cwd cut to 200>-<hash>`, and Walnut does not compute that hash. The team reader
 * built every path from the cwd's plain encoding, so the panel of such a session was empty
 * (2026-12-17), whether its history was plain or archived: its lead transcript was "not
 * there" and its subagent folder was looked for where it never was.
 *
 * Such a session is read through the process manager's file commands, which find the folder
 * (fs.find, narrowed to the folders a long cwd's name can be) and answer a plain and an
 * archived file the same, restoring nothing (transcript-read-through.ts).
 *
 * The host side is the real file commands (createDaemonFsRead) over a temp tree; only the
 * link between the server and its process manager is a stand-in.
 *
 * MACHINE SAFETY: every file is made up, under a temp dir this file makes and removes;
 * CLAUDE_CONFIG_DIR points the lookups at it and is put back.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const wire = vi.hoisted(() => ({
  host: null as null | Record<string, (c: Record<string, unknown>) => Promise<{ ok: boolean; data?: Record<string, unknown>; error?: string }>>,
  sent: [] as Array<{ cmd: string; args: Record<string, unknown> }>,
}))

vi.mock('../../src/core/hosts/link.js', () => ({
  linkTarget: () => ({}),
  link: async () => ({
    send: async (cmd: string, args: Record<string, unknown>) => {
      wire.sent.push({ cmd, args })
      const answer = wire.host?.[cmd]
      if (!answer) return { ok: false, error: 'unexpected ' + cmd }
      const a = await answer({ cmd, ...args })
      return { ok: a.ok, ...(a.data ?? {}), ...(a.error ? { error: a.error } : {}) }
    },
  }),
}))
vi.mock('../../src/core/config-manager.js', () => ({ getConfig: async () => ({}) }))

import { createDaemonFsRead } from '../../src/providers/daemon-fs-read.js'
import { archiveTranscripts, setArchiveInfo } from '../../src/providers/transcript-archive.js'
import { resetReadThrough } from '../../src/providers/transcript-read-through.js'
import { extractTeamsFromLeadJsonlRemote, getLeadSessionJsonlPath, readRemoteSubagentJsonls, resetTeamLeadLooks, teamFilesHost } from '../../src/core/team-reader.js'
import { isSafeForProjectEncoding } from '../../src/core/session-file-reader.js'

const DAY = 86_400_000
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-team-folder-')))
const home = path.join(tmp, 'home')
const claudeHome = path.join(home, '.claude')
const projects = path.join(claudeHome, 'projects')
const LONG_CWD = '/work/' + 'a-rather-long-folder-name/'.repeat(10) + 'repo'
const PREFIX = LONG_CWD.replace(/[^a-zA-Z0-9]/g, '-').slice(0, 200) + '-'
/** The folder Claude Code would make for LONG_CWD: the cut name and a hash (made up here). */
const hashedFolder = path.join(projects, PREFIX + 'z81kq0')
const SHORT_CWD = '/work/short/repo'
const shortFolder = path.join(projects, SHORT_CWD.replace(/[^a-zA-Z0-9]/g, '-'))
const TEAM = 'made-up-team'
const PROMPT = 'You are the reviewer of the made-up change. Read every file twice.'
let restores: unknown[] = []
let envBefore: string | undefined

const pad = (i: number) => JSON.stringify({ type: 'assistant', uuid: `u-${i}`, message: { content: `made-up reply ${i} ${(i * 2654435761 % 1e9).toString(36).repeat(10)}` } }) + '\n'
const leadBody = (agent: string) =>
  JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'tool-1', name: 'Agent', input: { team_name: TEAM, name: agent, prompt: PROMPT, model: 'made-up-model', subagent_type: 'reviewer' } }] } }) + '\n'
  + Array.from({ length: 400 }, (_, i) => pad(i)).join('')
const agentBody = (agent: string) =>
  JSON.stringify({ type: 'user', message: { content: `<teammate-message from="${agent}">start</teammate-message> ${PROMPT}` } }) + '\n'
  + Array.from({ length: 200 }, (_, i) => pad(i + 5000)).join('')

/** A made-up session with one teammate, five days old, in `folder`. */
function makeSession(folder: string, sid: string, agent: string): void {
  const old = (Date.now() - 5 * DAY) / 1000
  const put = (rel: string, body: string) => {
    const p = path.join(folder, rel)
    fs.mkdirSync(path.dirname(p), { recursive: true })
    fs.writeFileSync(p, body)
    fs.utimesSync(p, old, old)
  }
  put(`${sid}.jsonl`, leadBody(agent))
  put(`${sid}/subagents/agent-a1.jsonl`, agentBody(agent))
}

/** Both steps of the archive: compress and set aside, then remove the originals. */
async function archiveAll(): Promise<void> {
  const opts = { olderThanMs: 60 * DAY, now: Date.now() + 100 * DAY }
  expect((await archiveTranscripts([projects], opts)).failed).toBe(0)
  await archiveTranscripts([projects], opts)
}

/** Every file of the made-up home with its size and mtime: what a read must leave as it was. */
function snapshot(dir = projects, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) snapshot(p, out)
    else { const s = fs.statSync(p); out.push(`${path.relative(projects, p)} ${s.size} ${s.mtimeMs}`) }
  }
  return out
}

/** What the team panel's two routes read for a session: its members, and one member's conversation. */
async function panel(sid: string, cwd: string, agent: string) {
  const host = await teamFilesHost(sid, cwd, undefined)
  if (!host) return { host, members: [] as string[], matched: [] as string[], events: 0 }
  const teams = await extractTeamsFromLeadJsonlRemote(sid, host, cwd)
  const { matched } = await readRemoteSubagentJsonls(sid, host, cwd, agent, PROMPT)
  return {
    host,
    members: (teams.get(TEAM) ?? []).map((a) => `${a.name} ${a.agentType} ${a.model}`),
    matched: [...matched.keys()],
    events: [...matched.values()].reduce((n, c) => n + c.split('\n').filter(Boolean).length, 0),
  }
}

beforeAll(() => {
  envBefore = process.env.CLAUDE_CONFIG_DIR
  process.env.CLAUDE_CONFIG_DIR = claudeHome
  for (let i = 0; i < 40; i++) fs.mkdirSync(path.join(projects, `-work-p${i}`), { recursive: true })
  setArchiveInfo((msg, fields) => restores.push({ msg, ...fields }))
  wire.host = createDaemonFsRead({ HOME_DIR: home, CLAUDE_CONFIG_HOME: claudeHome, CLAUDE_PROJECTS_DIRS: [projects], childUse: {} as never }).answers as never
})
afterAll(() => {
  if (envBefore === undefined) delete process.env.CLAUDE_CONFIG_DIR
  else process.env.CLAUDE_CONFIG_DIR = envBefore
  setArchiveInfo(() => {})
  resetReadThrough()
  fs.rmSync(tmp, { recursive: true, force: true })
})
beforeEach(() => { wire.sent = []; restores = []; resetTeamLeadLooks() })

describe('the team panel of a session in a folder whose name ends in a hash', () => {
  const SID = '7a000000-0000-4000-8000-0000000000b1'
  const WANT = { host: '__local__', members: ['reviewer-one reviewer made-up-model'], matched: ['agent-a1.jsonl'], events: 201 }

  it('the cwd is one whose folder name Walnut cannot compute, and nothing is at the computed path', () => {
    expect(isSafeForProjectEncoding(LONG_CWD)).toBe(false)
    makeSession(hashedFolder, SID, 'reviewer-one')
    expect(fs.existsSync(getLeadSessionJsonlPath(SID, LONG_CWD))).toBe(false)
  })

  it('plain: its members and a member\'s conversation are found and read', async () => {
    const walks = vi.spyOn(fs.promises, 'readdir')
    expect(await panel(SID, LONG_CWD, 'reviewer-one')).toEqual(WANT)
    // The process manager is asked about the session's own folder, never the path computed from the cwd,
    // and for no find: the one look this machine made answers where the session is.
    const paths = wire.sent.map((s) => String(s.args.path))
    expect(paths.length).toBeGreaterThan(0)
    expect(paths.filter((p) => !p.startsWith(hashedFolder + path.sep))).toEqual([])
    expect(wire.sent.filter((s) => s.cmd === 'fs.find')).toEqual([])
    // Asked again (an open teammate is, every few seconds): the project folders are not walked again.
    const walked = walks.mock.calls.filter((c) => String(c[0]) === projects).length
    expect(walked).toBe(1)
    expect(await panel(SID, LONG_CWD, 'reviewer-one')).toEqual(WANT)
    expect(walks.mock.calls.filter((c) => String(c[0]) === projects).length).toBe(walked)
    walks.mockRestore()
  })

  it('archived: the same answer out of the archive, and nothing comes back to disk', async () => {
    await archiveAll()
    expect(fs.existsSync(path.join(hashedFolder, `${SID}.jsonl`))).toBe(false)
    expect(fs.existsSync(path.join(hashedFolder, `${SID}.jsonl.gz`))).toBe(true)
    expect(fs.existsSync(path.join(hashedFolder, SID, 'subagents', 'agent-a1.jsonl'))).toBe(false)
    const before = snapshot()
    expect(await panel(SID, LONG_CWD, 'reviewer-one')).toEqual(WANT)
    expect(snapshot()).toEqual(before)
    expect(restores).toEqual([])
  })

  it('a session with no transcript on this machine at all is still read as local files, and is looked for once, not on every ask', async () => {
    const walks = vi.spyOn(fs.promises, 'readdir')
    const none = '7a000000-0000-4000-8000-00000000dead'
    expect(await teamFilesHost(none, LONG_CWD, undefined)).toBeNull()
    expect(await teamFilesHost(none, LONG_CWD, undefined)).toBeNull()
    expect(walks.mock.calls.filter((c) => String(c[0]) === projects).length).toBe(1)
    walks.mockRestore()
  })
})

describe('the sessions that were read before are read the same', () => {
  const SID = '7a000000-0000-4000-8000-0000000000c2'

  it('plain in the folder its cwd names: read as this machine\'s own files, the process manager is not asked', async () => {
    makeSession(shortFolder, SID, 'reviewer-two')
    expect(await teamFilesHost(SID, SHORT_CWD, undefined)).toBeNull()
    expect(wire.sent).toEqual([])
  })

  it('archived in the folder its cwd names: read through the process manager, nothing restored', async () => {
    await archiveAll()
    const before = snapshot()
    expect(await panel(SID, SHORT_CWD, 'reviewer-two')).toEqual({ host: '__local__', members: ['reviewer-two reviewer made-up-model'], matched: ['agent-a1.jsonl'], events: 201 })
    expect(snapshot()).toEqual(before)
    expect(restores).toEqual([])
  })

  it('a session on another host is read through that host', async () => {
    expect(await teamFilesHost(SID, SHORT_CWD, 'devbox')).toBe('devbox')
  })
})

describe('a session on another host in a folder whose name ends in a hash', () => {
  it('its subagent folder is found by one find, narrowed to the folders named like the cwd, and remembered', async () => {
    const SID = '7a000000-0000-4000-8000-0000000000b1'
    const first = await readRemoteSubagentJsonls(SID, 'devbox', LONG_CWD, 'reviewer-one', PROMPT)
    expect([...first.matched.keys()]).toEqual(['agent-a1.jsonl'])
    const again = await readRemoteSubagentJsonls(SID, 'devbox', LONG_CWD, 'reviewer-one', PROMPT)
    expect([...again.matched.keys()]).toEqual(['agent-a1.jsonl'])
    const finds = wire.sent.filter((s) => s.cmd === 'fs.find')
    expect(finds.length).toBe(1)
    expect(finds[0]!.args).toMatchObject({ name: `${SID}.jsonl`, dirPrefix: PREFIX })
  })

  it('one that is not found is not looked for again on every ask', async () => {
    const none = '7a000000-0000-4000-8000-00000000dead'
    await readRemoteSubagentJsonls(none, 'devbox', LONG_CWD, 'reviewer-one', PROMPT)
    const finds = wire.sent.filter((s) => s.cmd === 'fs.find').length
    expect(finds).toBeGreaterThan(0)
    await readRemoteSubagentJsonls(none, 'devbox', LONG_CWD, 'reviewer-one', PROMPT)
    expect(wire.sent.filter((s) => s.cmd === 'fs.find').length).toBe(finds)
  })
})
