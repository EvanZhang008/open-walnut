/**
 * A machine marked as one other people use (`shared_hosts`) gives up the files of tasks kept local, however
 * many of its copy they are: the memory files, the notes and the pictures. Those rows go by a rule, so the
 * half rule that protects a copy from a leader that lost its store must not keep them there. The real copies
 * of a host behind an in-process link; `old` ones know nothing of it, as the builds before this one.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-host-shared-files', { CLOUD_MODE: false }))
vi.mock('../../../src/core/skill-store.js', () => ({ listAllSkills: async () => [] }))

import { CONFIG_FILE, MEMORY_DIR, WALNUT_HOME } from '../../../src/constants.js'
import { announceConfigWritten } from '../../../src/core/config-manager.js'
import { addTask, addTasksBulk } from '../../../src/core/task-manager.js'
import { artifactsDir } from '../../../src/core/artifacts/paths.js'
import { setNotesRoot } from '../../../src/core/notes/note-paths.js'
import { syncHostReplica, sha12, _resetHostReplicaForTesting, _hostReplicaSavedForTesting, type ReplicaTarget } from '../../../src/core/host-replica.js'
import { syncAttachments, _resetAttachmentReplicaForTesting } from '../../../src/core/attachment-replica.js'
import { _localHeldRestartForTesting, sharedStillHolding } from '../../../src/core/hosts/local-held.js'
import { createHostReplica } from '../../../src/providers/host-replica-core.js'
import { createAttachmentCopy } from '../../../src/providers/attachment-copy-core.js'
import { peekKindState, _resetReplicaStatusForTesting } from '../../../src/core/replication/replica-status.js'

const HOLD = { target: 'acme', state: 'chosen' as const, at: '2026-11-21T00:00:00.000Z' }
const LOCAL = 'quince bed'
const dirs: string[] = []

const write = (abs: string, body: string): void => { fs.mkdirSync(path.dirname(abs), { recursive: true }); fs.writeFileSync(abs, body) }
function marked(on: boolean): void {
  write(CONFIG_FILE, `version: 1\nhosts:\n  devbox: { hostname: devbox.example.test }\n${on ? 'shared_hosts: { devbox: true }\n' : ''}`)
  announceConfigWritten()
}

type Params = Record<string, unknown>
/** What a copy from before this build makes of a command: it reads no `leftOut` and no `sayGoing`, 200 left-out folders at most, and its refusal says no more than the counts. */
function asOld(params: Params): Params {
  const { leftOut: _unknown, sayGoing: _unasked, ...p } = params
  const opts = p.opts as { keepExclude?: string[] } | undefined
  return { ...p, ...(opts?.keepExclude ? { opts: { ...opts, keepExclude: opts.keepExclude.slice(0, 200) } } : {}), ...(Array.isArray(p.exclude) ? { exclude: p.exclude.slice(0, 200) } : {}) }
}
function oldRefusal(reply: Params): Params {
  const detail = reply.detail as Params | undefined
  if (!detail) return reply
  const { unexplained: _unknown, ...rest } = detail
  return { ...reply, detail: rest }
}

function host(o: { old?: boolean } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-shared-files-host-'))
  dirs.push(dir)
  const sent: Array<{ cmd: string; params: Params }> = []
  const copy = createHostReplica({ fs, path, dir, now: () => Date.now(), keyOf: (v) => crypto.createHash('sha1').update(v).digest('hex').slice(0, 16), hash: sha12, log: () => {} })
  const pictures = createAttachmentCopy({ fs, path, crypto, dirOf: () => path.join(dir, 'pictures'), log: () => {} })
  const answer = async (cmd: string, p: Params): Promise<Params> => {
    if (cmd.startsWith('attachments.')) return pictures.command(p.home as string, cmd, p)
    try {
      const home = p.home as string
      if (cmd === 'replica.sync') return { ok: true, ...copy.sync(home, p.kind, p.entries, p.asOf, p.opts as never, { confirm: p.confirm, confirmFor: p.confirmFor }, p) }
      if (cmd === 'replica.put') return { ok: true, ...copy.put(home, p.kind, p.files) }
      return { ok: true, ...copy.drop(home, p.kind) }
    } catch (err) {
      const e = err as Error & { code?: unknown; detail?: unknown }
      return { ok: false, error: e.message, ...(typeof e.code === 'string' ? { errorKind: e.code, detail: e.detail } : {}) }
    }
  }
  const target: ReplicaTarget = {
    hostKey: 'devbox', moves: true, attachments: true,
    send: async (cmd, params) => {
      sent.push({ cmd, params })
      return o.old ? oldRefusal(await answer(cmd, asOld(params))) : answer(cmd, params)
    },
  }
  /** Files on the host's disk whose text or listed name has `word`. */
  const files = (word: string): number => {
    let n = 0
    const walk = (at: string): void => {
      for (const e of fs.readdirSync(at, { withFileTypes: true })) {
        const f = path.join(at, e.name)
        if (e.isDirectory()) walk(f)
        else if (fs.readFileSync(f, 'utf8').includes(word)) n++
      }
    }
    walk(dir)
    return n
  }
  return { target, files, sent, copy, pictures }
}
const actions = async (t: ReplicaTarget): Promise<string[]> => (await syncHostReplica(t)).map((r) => `${r.kind} ${r.action}${r.error ? ` ${r.error}` : ''}`)

beforeEach(async () => {
  await _hostReplicaSavedForTesting()
  await _localHeldRestartForTesting()
  fs.rmSync(WALNUT_HOME, { recursive: true, force: true })
  setNotesRoot(null)
  _resetHostReplicaForTesting()
  _resetAttachmentReplicaForTesting()
  _resetReplicaStatusForTesting()
})
afterEach(() => { for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }) })

async function localTasks(count: number): Promise<string[]> {
  return (await addTasksBulk(Array.from({ length: count }, (_, i) => ({ title: `Quince ${i}`, project: 'Garden', source: 'local', sync_hold: HOLD })) as never)).map((t) => t.id)
}

describe.each([['a host of this build', false], ['a host of an older build', true]])('%s, marked as one other people use', (_name, old) => {
  it('gives up the memory files of local tasks in the next round, also when they are most of what it holds', async () => {
    marked(false)
    const [local] = await localTasks(1)
    const open = (await addTask({ title: 'Seed list', project: 'Garden' })).task.id
    for (let i = 0; i < 180; i++) write(path.join(MEMORY_DIR, 'sessions', `quince-${i}.md`), `# Session\nTask: ${local}\n${LOCAL} ${i}`)
    for (let i = 0; i < 100; i++) write(path.join(MEMORY_DIR, 'sessions', `seeds-${i}.md`), `# Session\nTask: ${open}\nseed row ${i}`)
    const h = host({ old })
    await actions(h.target)
    expect([h.files(LOCAL), h.files('seed row')]).toEqual([180, 100])

    marked(true)
    expect(await actions(h.target)).toContain('memory synced')
    expect([h.files(LOCAL), h.files('seed row')]).toEqual([0, 100])
    expect(peekKindState('host:devbox', 'host-memory')?.lastRefusal, 'no removal for the user to confirm').toBeUndefined()

    marked(false)
    await actions(h.target)
    expect(h.files(LOCAL), 'its own again').toBe(180)
  }, 120_000)

  it('gives up the notes and pictures of more local tasks than a short list names', async () => {
    marked(false)
    setNotesRoot(artifactsDir())
    const open = (await addTask({ title: 'Seed list', project: 'Garden' })).task.id
    const local = await localTasks(500)
    const folder = (id: string): string => path.join(artifactsDir(), 'nodes', id, 'notes')
    for (const [i, id] of local.entries()) { write(path.join(folder(id), 'plan.md'), `${LOCAL} ${i}`); write(path.join(folder(id), 'bed.png'), `${LOCAL} picture ${i}`) }
    for (let i = 0; i < 50; i++) { write(path.join(folder(open), `n${i}.md`), `seed row ${i}`); write(path.join(folder(open), `n${i}.png`), `seed row picture ${i}`) }
    const h = host({ old })
    await actions(h.target)
    expect([h.files(LOCAL), h.files('seed row')]).toEqual([1000, 100])

    marked(true)
    expect(await actions(h.target)).toContain('notes synced')
    expect([h.files(LOCAL), h.files('seed row')]).toEqual([0, 100])
    for (const id of local.slice(-3)) {
      expect(h.pictures.keys(WALNUT_HOME).some((k) => k.includes(id)), 'no name of a picture either').toBe(false)
      if (!old) expect(h.copy.keepsNote(WALNUT_HOME, `nodes/${id}/notes/plan.md`), 'a read there says the note is only on the Mac').toBe(false)
    }
    const before = h.sent.length
    await actions(h.target)
    expect(h.sent.slice(before).filter((s) => s.cmd !== 'attachments.status'), 'nothing is left to say').toEqual([])
  }, 240_000)

  it('still refuses a list that lost most of its rows for no reason the leader names', async () => {
    marked(false)
    const [local] = await localTasks(1)
    for (let i = 0; i < 40; i++) write(path.join(MEMORY_DIR, 'sessions', `quince-${i}.md`), `# Session\nTask: ${local}\n${LOCAL} ${i}`)
    for (let i = 0; i < 240; i++) write(path.join(MEMORY_DIR, 'daily', `row-${i}.md`), `seed row ${i}`)
    const h = host({ old })
    await actions(h.target)
    marked(true)
    fs.rmSync(path.join(MEMORY_DIR, 'daily'), { recursive: true, force: true })
    expect((await actions(h.target)).join()).toContain('memory failed manifest_removes_most_rows')
    expect(h.files('seed row')).toBe(240)
    expect(peekKindState('host:devbox', 'host-memory')?.refusals, 'the user is asked').toBe(1)
  }, 120_000)
})

describe('a fill of pictures under way', () => {
  it('goes on by what the host keeps by then, not by what it kept when the fill began', async () => {
    setNotesRoot(artifactsDir())
    for (const name of ['quince', 'seeds']) for (let i = 0; i < 3; i++) write(path.join(artifactsDir(), name, `${i}.png`), `${name} ${i}`)
    const h = host()
    let went = 0
    const target = { ...h.target, send: async (cmd: string, p: Params) => {
      if (cmd === 'attachments.put' && went++ === 0) expect(await syncAttachments(target, { on: true, exclude: ['quince'] })).toEqual({ action: 'skipped' })
      return h.target.send(cmd, p)
    } }
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      expect(await syncAttachments(target, { on: true, exclude: [] })).toMatchObject({ action: 'synced', more: true })
      expect(went, 'the other files of the old list stay here').toBe(1)
      await vi.advanceTimersByTimeAsync(20_000)
      vi.useRealTimers()
      await vi.waitFor(() => expect(h.pictures.keys(WALNUT_HOME)).toEqual(['seeds/0.png', 'seeds/1.png', 'seeds/2.png']))
      expect(h.files('quince')).toBe(0)
    } finally { vi.useRealTimers() }
  })
})

describe('a name is sent only to take away what is there', () => {
  /** Everything a round says to the host, as text. */
  const said = (h: ReturnType<typeof host>): string => JSON.stringify(h.sent)
  const names = (): string[] => { const out: string[] = []; const walk = (at: string): void => { for (const e of fs.readdirSync(at, { withFileTypes: true })) { const f = path.join(at, e.name); if (e.isDirectory()) walk(f); else if (fs.readFileSync(f, 'utf8').includes('quince graft')) out.push(f) } }; walk(dirs.at(-1)!); return out }

  it('no list names a file of a local task to a machine that never had one: notes too large to copy, memory files, left-out notes', async () => {
    write(CONFIG_FILE, 'version: 1\nhosts:\n  devbox: { hostname: devbox.example.test }\nshared_hosts: { devbox: true }\n')
    setNotesRoot(artifactsDir())
    const [local] = await localTasks(1)
    const folder = `nodes/${local}/notes`
    write(path.join(artifactsDir(), folder, 'quince graft plan.md'), 'x'.repeat(1024 * 1024 + 1))
    write(path.join(artifactsDir(), folder, 'quince graft.png'), LOCAL)
    write(path.join(artifactsDir(), 'free', 'seed catalogue.md'), 'x'.repeat(1024 * 1024 + 1))
    write(path.join(MEMORY_DIR, 'sessions', 'quince graft.md'), `# Session\nTask: ${local}\n${LOCAL}`)
    write(CONFIG_FILE, `version: 1\nhosts:\n  devbox: { hostname: devbox.example.test, keep: { notes: true, notes_exclude: ['${folder}/quince graft list.md', 'attic'] } }\nsearch: { excluded_folders: ['${folder}/quince graft beds', 'shed'] }\nshared_hosts: { devbox: true }\n`)
    announceConfigWritten()
    const h = host()
    await actions(h.target)
    expect(said(h)).not.toContain('quince graft')
    expect(names()).toEqual([])
    const opts = h.sent.find((s) => s.cmd === 'replica.sync' && s.params.kind === 'notes')!.params.opts
    expect(opts, 'the names of no local task still go').toEqual({ searchExclude: ['shed'], keepExclude: ['attic', `nodes/${local}`], tooBig: ['free/seed catalogue.md'] })
  }, 60_000)

  it('a host whose last list is not known here is told only the names it says it holds', async () => {
    marked(false)
    const [local] = await localTasks(1)
    for (let i = 0; i < 250; i++) write(path.join(MEMORY_DIR, 'sessions', `held-${i}.md`), `# Session\nTask: ${local}\n${LOCAL} ${i}`)
    const h = host()
    await actions(h.target)
    expect(h.files(LOCAL)).toBe(250)
    // A start that lost what each host took, and a file the host never saw.
    await _hostReplicaSavedForTesting()
    fs.rmSync(path.join(WALNUT_HOME, 'cache', 'host-replica'), { recursive: true, force: true })
    _resetHostReplicaForTesting()
    write(path.join(MEMORY_DIR, 'sessions', 'quince graft.md'), `# Session\nTask: ${local}\n${LOCAL}`)
    marked(true)
    h.sent.length = 0
    expect(await actions(h.target)).toContain('memory synced')
    expect(h.files(LOCAL)).toBe(0)
    expect(said(h)).not.toContain('quince graft')
  }, 120_000)

  it('an older copy is named none of them while its count says it lacks some: the user is asked instead', async () => {
    marked(false)
    const [local] = await localTasks(1)
    for (let i = 0; i < 250; i++) write(path.join(MEMORY_DIR, 'sessions', `held-${i}.md`), `# Session\nTask: ${local}\n${LOCAL} ${i}`)
    const h = host({ old: true })
    await actions(h.target)
    await _hostReplicaSavedForTesting()
    fs.rmSync(path.join(WALNUT_HOME, 'cache', 'host-replica'), { recursive: true, force: true })
    _resetHostReplicaForTesting()
    write(path.join(MEMORY_DIR, 'sessions', 'quince graft.md'), `# Session\nTask: ${local}\n${LOCAL}`)
    marked(true)
    h.sent.length = 0
    expect((await actions(h.target)).join()).toContain('memory failed manifest_removes_most_rows')
    expect(said(h)).not.toContain('quince graft')
    expect(peekKindState('host:devbox', 'host-memory')?.refusals).toBe(1)
  }, 120_000)
})

describe('a machine marked while a round fills it', () => {
  it('gets no memory file of a local task after the mark, and gives up those that went', async () => {
    marked(false)
    const [local] = await localTasks(1)
    const open = (await addTask({ title: 'Seed list', project: 'Garden' })).task.id
    const pad = 'row '.repeat(25_000)
    for (let i = 0; i < 30; i++) {
      write(path.join(MEMORY_DIR, 'sessions', `quince-${i}.md`), `# Session\nTask: ${local}\n${LOCAL} ${i}\n${pad}`)
      write(path.join(MEMORY_DIR, 'sessions', `seeds-${i}.md`), `# Session\nTask: ${open}\nseed row ${i}\n${pad}`)
    }
    const h = host()
    let puts = 0
    let after = 0
    const target: ReplicaTarget = { ...h.target, send: async (cmd, p) => {
      if (cmd === 'replica.put' && p.kind === 'memory') {
        if (puts > 1) after += (p.files as Array<{ body: string }>).filter((f) => f.body.includes(LOCAL)).length
        if (++puts === 2) marked(true)
      }
      return h.target.send(cmd, p)
    } }
    const r = await actions(target)
    expect(puts, 'the fill was under way').toBeGreaterThan(2)
    expect(after, 'files of a local task sent after the mark').toBe(0)
    expect(r.filter((a) => a === 'memory synced').length, 'the round after it starts at once').toBe(2)
    expect([h.files(LOCAL), h.files('seed row')]).toEqual([0, 30])
  }, 120_000)
})

describe('what the settings page says a marked machine still holds', () => {
  it('a machine marked while it is away: named, through a restart, until the round that takes the copies off it', async () => {
    marked(false)
    setNotesRoot(artifactsDir())
    const [local] = await localTasks(1)
    write(path.join(MEMORY_DIR, 'sessions', 'quince.md'), `# Session\nTask: ${local}\n${LOCAL}`)
    write(path.join(artifactsDir(), 'nodes', local!, 'notes', 'bed.png'), LOCAL)
    const h = host()
    await actions(h.target)
    expect(h.files(LOCAL)).toBe(2)
    expect(await sharedStillHolding(), 'the user\'s own: nothing to say').toEqual([])
    marked(true)
    expect(await sharedStillHolding()).toEqual(['devbox'])
    await actions({ ...h.target, send: async () => { throw new Error('link down') } })
    await _localHeldRestartForTesting()
    expect(await sharedStillHolding(), 'still away, and this server restarted').toEqual(['devbox'])
    await actions(h.target)
    expect(h.files(LOCAL)).toBe(0)
    expect(await sharedStillHolding()).toEqual([])
    await _localHeldRestartForTesting()
    expect(await sharedStillHolding()).toEqual([])
  }, 60_000)

  it('nothing of a machine that was marked before it held anything', async () => {
    marked(true)
    await localTasks(1)
    await actions(host().target)
    expect(await sharedStillHolding()).toEqual([])
  }, 60_000)
})
