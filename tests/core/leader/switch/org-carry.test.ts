/**
 * The org nodes' records kept with the standby between switches (src/core/leader/switch/session-carry.ts
 * orgCarrySource, `<standby dir>/carry-org`): a VP's or lead's session on this machine's own daemon, in its task folder
 * outside the data home, has its transcripts, memory and task list taken by real standby batches; never another
 * host's session, an archived row, a folder in the home (the carry's), a task that is no lead, or anything else of the
 * engine's dir. A node that left the machine leaves the copy with the next batch.
 */
import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { snapshotTo } from '../../../../src/core/standby/index.js'
import { carryOrgTargetDir, carryTargetDir, removeCopyTree } from '../../../../src/core/standby/target-files.js'
import { engineFolderName } from '../../../../src/core/leader/switch/home-sessions.js'
import { orgCarrySelection, orgCarrySource } from '../../../../src/core/leader/switch/session-carry.js'
import type { SessionRecord } from '../../../../src/core/types.js'

const tmp: string[] = []
afterEach(async () => { for (const d of tmp.splice(0)) await removeCopyTree(d) })
const dir = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'org-carry-')); tmp.push(d); return fs.realpathSync(d) }
const sid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const write = (p: string, s: string) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, s) }
const rec = (n: number, taskId: string, cwd: string, extra: Partial<SessionRecord> = {}) => ({ claudeSessionId: sid(n), taskId, cwd, process_status: 'idle', ...extra }) as SessionRecord

function listCopy(target: string): string[] {
  const out: string[] = []
  const walk = (d: string, rel: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name
      if (e.isDirectory()) walk(path.join(d, e.name), r)
      else out.push(r)
    }
  }
  const copy = path.join(target, 'copy')
  if (fs.existsSync(copy)) walk(copy, '')
  return out.sort()
}

function world() {
  const root = dir()
  const home = path.join(root, 'home')
  const vpDir = path.join(root, 'tasks', 'vp-1')
  const leadDir = path.join(root, 'tasks', 'lead-2')
  const plainDir = path.join(root, 'tasks', 'plain-3')
  for (const d of [home, vpDir, leadDir, plainDir, path.join(home, 'notes')]) fs.mkdirSync(d, { recursive: true })
  const eng = path.join(root, 'claude')
  const F = (cwd: string) => engineFolderName(cwd)!
  write(path.join(eng, 'projects', F(vpDir), `${sid(1)}.jsonl`), '{"t":"vp"}\n')
  write(path.join(eng, 'projects', F(vpDir), sid(1), 'subagents', 'agent-a.jsonl'), '{"s":1}\n')
  write(path.join(eng, 'projects', F(vpDir), 'memory', 'MEMORY.md'), '# the VP folder\n')
  // An earlier session in the VP's folder, no node's now: not the org carry's.
  write(path.join(eng, 'projects', F(vpDir), `${sid(7)}.jsonl`), '{"t":"an earlier session"}\n')
  write(path.join(eng, 'projects', F(vpDir), sid(7), 'subagents', 'agent-z.jsonl'), '{"s":7}\n')
  write(path.join(eng, 'projects', F(leadDir), `${sid(2)}.jsonl`), '{"t":"lead"}\n')
  write(path.join(eng, 'projects', F(plainDir), `${sid(3)}.jsonl`), '{"t":"plain"}\n')
  write(path.join(eng, 'projects', F(path.join(home, 'notes')), `${sid(5)}.jsonl`), '{"t":"in the home"}\n')
  write(path.join(eng, 'tasks', sid(1), '1.json'), '{"subject":"reply to the board"}')
  write(path.join(eng, 'tasks', sid(3), '1.json'), '{"subject":"plain task"}')
  write(path.join(eng, '.credentials.json'), '{"token":"fake"}')
  write(path.join(eng, 'settings.json'), '{}')
  const leads = new Set(['vp-1', 'lead-2', 'lead-home', 'lead-away', 'lead-old'])
  const records = [
    rec(1, 'vp-1', vpDir),
    rec(2, 'lead-2', leadDir, { host: '__local__' }),
    rec(3, 'plain-3', plainDir),
    rec(4, 'lead-away', leadDir, { host: 'devbox' }),
    rec(5, 'lead-home', path.join(home, 'notes')),
    rec(6, 'lead-old', plainDir, { archived: true }),
  ]
  return { root, home, eng, vpDir, leadDir, F, leads, records }
}

describe('the org nodes\' carry', () => {
  it('takes each lead\'s folder on this machine\'s own daemon and its task list, nothing else of the engine\'s dir', async () => {
    const w = world()
    const sel = orgCarrySelection(w.records, w.leads, w.home)
    expect([...sel.folders].sort()).toEqual([w.F(w.vpDir), w.F(w.leadDir)].sort())
    expect([...sel.sids].sort()).toEqual([sid(1), sid(2)])
    const src = await orgCarrySource(w.home, { records: w.records, leadIds: w.leads, engineDir: w.eng })
    const target = carryOrgTargetDir(path.join(w.root, 'standby'))
    const out = await snapshotTo(src!.root, target, { place: src!.place, stagingDir: src!.stagingDir })
    expect(out.ok).toBe(true)
    expect(listCopy(target)).toEqual([
      `projects/${w.F(w.leadDir)}/${sid(2)}.jsonl`,
      `projects/${w.F(w.vpDir)}/${sid(1)}.jsonl`,
      `projects/${w.F(w.vpDir)}/${sid(1)}/subagents/agent-a.jsonl`,
      `projects/${w.F(w.vpDir)}/memory/MEMORY.md`,
      `tasks/${sid(1)}/1.json`,
    ].sort())
    // Its own target beside the carry, never inside it (the switch stop's final carry mirrors carry/ alone).
    expect(target).not.toBe(carryTargetDir(path.join(w.root, 'standby')))
    expect(src!.stagingDir).toMatch(/-org$/)
  })

  it('keeps the copy current: a new turn comes with the next batch, and a node that left this machine leaves the copy', async () => {
    const w = world()
    const target = carryOrgTargetDir(path.join(w.root, 'standby'))
    const batch = async (records: SessionRecord[]) => {
      const src = await orgCarrySource(w.home, { records, leadIds: w.leads, engineDir: w.eng })
      return snapshotTo(src!.root, target, { place: src!.place, stagingDir: src!.stagingDir })
    }
    expect((await batch(w.records)).ok).toBe(true)
    fs.appendFileSync(path.join(w.eng, 'projects', w.F(w.vpDir), `${sid(1)}.jsonl`), '{"t":"vp, a later turn"}\n')
    expect((await batch(w.records)).ok).toBe(true)
    expect(fs.readFileSync(path.join(target, 'copy', 'projects', w.F(w.vpDir), `${sid(1)}.jsonl`), 'utf8')).toContain('a later turn')
    // The VP moved to another machine (its row's host is that machine's now): its folder is no longer taken.
    const moved = w.records.map((r) => (r.taskId === 'vp-1' ? { ...r, host: 'cloud' } : r))
    expect((await batch(moved)).ok).toBe(true)
    expect(listCopy(target).some((f) => f.includes(w.F(w.vpDir)))).toBe(false)
    expect(listCopy(target).some((f) => f.includes(w.F(w.leadDir)))).toBe(true)
  })

  it('a lead in a worktree or a repository\'s subfolder: the memory of its repository comes, no other session of it', async () => {
    const w = world()
    const repo = path.join(w.root, 'code', 'repo')
    write(path.join(repo, '.git', 'HEAD'), 'ref: refs/heads/main\n')
    write(path.join(repo, '.git', 'worktrees', 'wt', 'commondir'), '../..\n')
    write(path.join(w.leadDir, '.git'), `gitdir: ${path.join(repo, '.git', 'worktrees', 'wt')}\n`)
    write(path.join(w.eng, 'projects', w.F(repo), 'memory', 'MEMORY.md'), '# the repository\n')
    write(path.join(w.eng, 'projects', w.F(repo), `${sid(8)}.jsonl`), '{"t":"another session of the repository"}\n')
    const src = await orgCarrySource(w.home, { records: w.records, leadIds: w.leads, engineDir: w.eng })
    const target = carryOrgTargetDir(path.join(w.root, 'standby'))
    expect((await snapshotTo(src!.root, target, { place: src!.place, stagingDir: src!.stagingDir })).ok).toBe(true)
    expect(listCopy(target).filter((f) => f.includes(`${w.F(repo)}/`))).toEqual([`projects/${w.F(repo)}/memory/MEMORY.md`])
  })

  it('no engine dir here: no batch', async () => {
    const w = world()
    expect(await orgCarrySource(w.home, { records: w.records, leadIds: w.leads, engineDir: path.join(w.root, 'none') })).toBeNull()
  })

  it('a read that answers no node runs no batch, so the copy a takeover may need stays', async () => {
    const w = world()
    expect(await orgCarrySource(w.home, { records: [], leadIds: w.leads, engineDir: w.eng })).toBeNull()
    expect(await orgCarrySource(w.home, { records: w.records, leadIds: new Set(), engineDir: w.eng })).toBeNull()
  })
})
