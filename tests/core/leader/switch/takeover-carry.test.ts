/**
 * The sessions in the data home after an automatic takeover (src/core/leader/switch/takeover-carry.ts): the takeover
 * promotes with the carry of their records as its last periodic batch left it, read behind the fence, and finds the old
 * home's engine folder (the old machine's spelling) in it. The moves themselves are the switch's (session-hosts.ts,
 * session-carry.ts: their own tests).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { homeFolderOfCarry, takeoverCarry } from '../../../../src/core/leader/switch/takeover-carry.js'
import { promoteFenced } from '../../../../src/core/leader/switch/takeover-job.js'
import { carryPlace, placeCarriedRecords } from '../../../../src/core/leader/switch/session-carry.js'
import { engineFolderName } from '../../../../src/core/leader/switch/home-sessions.js'
import { moveSessionHosts } from '../../../../src/core/leader/switch/session-hosts.js'
import Database from '../../../../src/lib/sqlite.js'
import type { SessionRecord } from '../../../../src/core/types.js'
import type { TargetState } from '../../../../src/core/leader/switch/flow.js'
import { snapshotTo } from '../../../../src/core/standby/index.js'
import { carryTargetDir, removeTree } from '../../../../src/core/standby/target-files.js'
import { removeTreeUntilGone } from '../../../helpers/remove-tree-until-gone.js'
import { StandbyTarget } from '../../../../src/core/standby/target.js'
import { dropFence, readFence, writeFence } from '../../../../src/core/standby/fence.js'
import { carryFenceHeld, CARRY_FENCE_HOLD_MS } from '../../../../src/core/leader/switch/takeover-settle.js'
import { CARRY_MAX_BEHIND_MS } from '../../../../src/core/leader/switch/takeover-carry.js'

const SID = '11111111-2222-4333-8444-555555555555'
const SUB_SID = '66666666-7777-4888-8999-aaaaaaaaaaaa'
// The old machine ran its home at /home/u/.open-walnut, a link to /local/home/u/.open-walnut: Claude Code named the
// folders by the real path.
const OLD_HOME = '/home/u/.open-walnut'
const HOME_FOLDER = '-local-home-u--open-walnut'
const until = async (what: string, fn: () => boolean, ms: number) => {
  const end = Date.now() + ms
  while (!fn()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`)
    await new Promise((r) => setTimeout(r, 20))
  }
}
const SUB_FOLDER = `${HOME_FOLDER}-projects-a`

describe('homeFolderOfCarry', () => {
  it('names the folder every other one starts with, spelled as the old machine named it', () => {
    expect(homeFolderOfCarry([`projects/${HOME_FOLDER}/${SID}.jsonl`, `projects/${SUB_FOLDER}/${SUB_SID}.jsonl`, `projects/${HOME_FOLDER}/memory/MEMORY.md`, `tasks/${SID}/1.json`], OLD_HOME)).toBe(HOME_FOLDER)
    expect(homeFolderOfCarry([`projects/${HOME_FOLDER}/memory/MEMORY.md`], OLD_HOME)).toBe(HOME_FOLDER)
  })

  it('names none when the carry does not show it: only a folder under the home, folders of two places, or none', () => {
    expect(homeFolderOfCarry([`projects/${SUB_FOLDER}/${SUB_SID}.jsonl`], OLD_HOME)).toBeNull()
    expect(homeFolderOfCarry([`projects/${HOME_FOLDER}/${SID}.jsonl`, `projects/-elsewhere/${SUB_SID}.jsonl`], OLD_HOME)).toBeNull()
    expect(homeFolderOfCarry([`tasks/${SID}/1.json`], OLD_HOME)).toBeNull()
    // Only folders under the home, one inside the other (the home's own is not in this carry): the outer is no home.
    expect(homeFolderOfCarry([`projects/${HOME_FOLDER}-plugin-data/${SID}.jsonl`, `projects/${HOME_FOLDER}-plugin-data-x/${SUB_SID}.jsonl`], OLD_HOME)).toBeNull()
    // A folder under the home whose last part happens to be the home's own name.
    expect(homeFolderOfCarry([`projects/${HOME_FOLDER}-sub--open-walnut/${SID}.jsonl`], OLD_HOME)).toBeNull()
  })
})

describe('takeoverCarry', () => {
  let root = ''
  const standby = () => path.join(root, 'b', 'standby')
  const engine = () => path.join(root, 'a', 'claude')
  const sel = { folders: new Set([HOME_FOLDER, SUB_FOLDER]), sids: new Set([SID, SUB_SID]) }
  const carryBatch = () => snapshotTo(engine(), carryTargetDir(standby()), { place: carryPlace(sel), stagingDir: path.join(root, 'a', 'staging') })
  const write = (rel: string, body: string) => {
    fs.mkdirSync(path.dirname(path.join(engine(), rel)), { recursive: true })
    fs.writeFileSync(path.join(engine(), rel), body)
  }

  beforeEach(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'takeover-carry-'))
    fs.mkdirSync(path.join(root, 'a', 'home'), { recursive: true })
    write(`projects/${HOME_FOLDER}/${SID}.jsonl`, '{"type":"user"}\n')
    write(`projects/${SUB_FOLDER}/${SUB_SID}.jsonl`, '{"type":"user"}\n')
    // The copy's own target: the home's batches.
    expect((await snapshotTo(path.join(root, 'a', 'home'), standby())).ok).toBe(true)
  })
  afterEach(async () => { await removeTreeUntilGone(root) })

  it('no carry here: none, and the sessions stay as before', async () => {
    expect(await takeoverCarry(standby(), { sourceHome: OLD_HOME })).toBeNull()
  })

  it('the promotion takes the carry behind the fence: its batch and the home folder, and no batch of the old leader lands in it meanwhile', async () => {
    expect((await carryBatch()).ok).toBe(true)
    const st = { id: 'takeover-c', from: 'machine-a', sourceHome: OLD_HOME, finalBatch: 1, takeover: { record: 1, batch: 1, takenAt: null } } as unknown as TargetState
    let late = ''
    let carryAtPromote: TargetState['carry']
    let saved = 0
    await promoteFenced({ st, standbyDir: standby(), save: () => { saved++ } }, async () => {
      // As target-job's promote reads it: at call time.
      carryAtPromote = st.carry
      write(`projects/${HOME_FOLDER}/${SID}.jsonl`, '{"type":"user"}\n{"type":"assistant"}\n')
      late = await carryBatch().then((o) => JSON.stringify(o), (e: Error) => e.message)
    })
    expect(carryAtPromote).toEqual({ batch: 1, homeFolder: HOME_FOLDER })
    expect(saved).toBe(1)
    expect(late).toMatch(/being promoted by takeover takeover-c/)
    expect(readFence(carryTargetDir(standby()))?.id).toBe('takeover-c')
    expect(readFence(standby())?.id).toBe('takeover-c')
    // A run of the job again (a resume) keeps what it took: the fence stood since.
    expect(await takeoverCarry(standby(), st)).toEqual({ batch: 1, homeFolder: HOME_FOLDER })
    // The job's end drops the fence of both targets: batches commit again (a rollback's copy is built again).
    dropFence(standby(), 'takeover-c')
    expect(readFence(carryTargetDir(standby()))).toBeNull()
    expect(readFence(standby())).toBeNull()
    expect((await carryBatch()).ok).toBe(true)
  }, 30_000)

  it('end to end on the data: the rows the old leader never stamped move here and their transcripts land under this home\'s folder', async () => {
    write(`projects/${HOME_FOLDER}/memory/MEMORY.md`, '# memory\n')
    expect((await carryBatch()).ok).toBe(true)
    const st = { id: 'takeover-e', from: 'machine-a', sourceHome: OLD_HOME, finalBatch: 1, takeover: { record: 1, batch: 1, takenAt: null } } as unknown as TargetState
    const carry = await takeoverCarry(standby(), st)
    expect(carry).toEqual({ batch: 1, homeFolder: HOME_FOLDER })
    // The promoted home: its sessions store as the copy holds it (rows as the old leader ran them, no stamp).
    const home = path.join(root, 'b', 'home')
    fs.mkdirSync(home, { recursive: true })
    const db = new Database(path.join(home, 'sessions.sqlite'))
    db.exec('CREATE TABLE sessions (claude_session_id TEXT PRIMARY KEY, host TEXT, cwd TEXT, provider TEXT, archived INTEGER DEFAULT 0, archive_reason TEXT, process_status TEXT, payload TEXT)')
    const ins = db.prepare('INSERT INTO sessions VALUES (?, NULL, ?, \'claude\', 0, NULL, ?, ?)')
    ins.run(SID, OLD_HOME, 'idle', '{}')
    ins.run(SUB_SID, `${OLD_HOME}/projects/a`, 'running', '{}')
    // Begun after the carry's last batch: its transcript never came.
    ins.run('99999999-9999-4999-8999-999999999999', OLD_HOME, 'idle', '{}')
    db.close()
    const r = moveSessionHosts(home, st.id, { oldMachine: 'machine-a', newMachine: 'machine-b', homes: { from: OLD_HOME, to: home, fromMachine: 'machine-a', toMachine: 'machine-b', carry: { standbyDir: standby(), homeFolder: carry!.homeFolder } } })
    expect(r).toMatchObject({ homeMoved: 3, homeEnded: 0 })
    const rows = (): SessionRecord[] => {
      const d = new Database(path.join(home, 'sessions.sqlite'), { readonly: true })
      try {
        return (d.prepare('SELECT * FROM sessions').all() as Array<Record<string, any>>).map((x) => ({ claudeSessionId: x.claude_session_id, cwd: x.cwd, host: x.host, archived: !!x.archived, leaderSwitch: JSON.parse(x.payload).leaderSwitch }) as unknown as SessionRecord)
      } finally { d.close() }
    }
    const ended = new Map<string, string>()
    const saved = new Map<string, Partial<SessionRecord>>()
    const engineB = path.join(root, 'b', 'claude')
    const out = await placeCarriedRecords({
      switchId: st.id, home, standbyDir: standby(), homeFolderFrom: carry!.homeFolder, engineDir: engineB,
      deps: { list: async () => rows(), save: async (sid, patch) => { saved.set(sid, patch) }, end: async (sid, why) => { ended.set(sid, why) }, release: async () => {}, startIdle: async () => {}, log: () => {} },
    })
    const here = engineFolderName(home)!
    expect(fs.readFileSync(path.join(engineB, 'projects', here, `${SID}.jsonl`), 'utf8')).toBe('{"type":"user"}\n')
    expect(fs.existsSync(path.join(engineB, 'projects', engineFolderName(path.join(home, 'projects', 'a'))!, `${SUB_SID}.jsonl`))).toBe(true)
    expect(fs.readFileSync(path.join(engineB, 'projects', here, 'memory', 'MEMORY.md'), 'utf8')).toBe('# memory\n')
    expect(out).toMatchObject({ sessions: 2, missing: ['99999999-9999-4999-8999-999999999999'] })
    expect(ended.get('99999999-9999-4999-8999-999999999999')).toMatch(/its history could not be put in place on this machine/)
    expect(saved.get(SID)?.leaderSwitch?.moved?.records).toBe('placed')
  }, 30_000)

  it('a placement after the carry moved on (a later batch than the promotion took) places none: each session ends with why, the carry stays', async () => {
    expect((await carryBatch()).ok).toBe(true)
    const st = { id: 'takeover-m', from: 'machine-a', sourceHome: OLD_HOME, finalBatch: 1, takeover: { record: 1, batch: 1, takenAt: null } } as unknown as TargetState
    const carry = (await takeoverCarry(standby(), st))!
    const home = path.join(root, 'b', 'home')
    fs.mkdirSync(home, { recursive: true })
    const db = new Database(path.join(home, 'sessions.sqlite'))
    db.exec('CREATE TABLE sessions (claude_session_id TEXT PRIMARY KEY, host TEXT, cwd TEXT, provider TEXT, archived INTEGER DEFAULT 0, archive_reason TEXT, process_status TEXT, payload TEXT)')
    db.prepare('INSERT INTO sessions VALUES (?, NULL, ?, \'claude\', 0, NULL, \'idle\', \'{}\')').run(SID, OLD_HOME)
    db.close()
    // The promotion's batch rides the rows (target-job.ts homeSessions, promote.ts).
    moveSessionHosts(home, st.id, { oldMachine: 'machine-a', newMachine: 'machine-b', homes: { from: OLD_HOME, to: home, fromMachine: 'machine-a', toMachine: 'machine-b', carry: { standbyDir: standby(), homeFolder: carry.homeFolder, batch: carry.batch } } })
    const rows = (): SessionRecord[] => {
      const d = new Database(path.join(home, 'sessions.sqlite'), { readonly: true })
      try {
        return (d.prepare('SELECT * FROM sessions').all() as Array<Record<string, any>>).map((x) => ({ claudeSessionId: x.claude_session_id, cwd: x.cwd, host: x.host, archived: !!x.archived, leaderSwitch: JSON.parse(x.payload).leaderSwitch }) as unknown as SessionRecord)
      } finally { d.close() }
    }
    expect(rows()[0]?.leaderSwitch?.moved?.carry).toMatchObject({ batch: 1 })
    // Past the fence hold, the old leader back: its carry batch 2 lands with what it ran after the takeover.
    write(`projects/${HOME_FOLDER}/${SID}.jsonl`, '{"type":"user"}\n{"type":"assistant","after":"the takeover"}\n')
    expect((await carryBatch()).ok).toBe(true)
    const ended = new Map<string, string>()
    const saved = new Map<string, Partial<SessionRecord>>()
    const engineB = path.join(root, 'b', 'claude')
    const out = await placeCarriedRecords({
      switchId: st.id, home, standbyDir: standby(), homeFolderFrom: carry.homeFolder, engineDir: engineB, batch: rows()[0]!.leaderSwitch!.moved!.carry!.batch,
      deps: { list: async () => rows(), save: async (sid, patch) => { saved.set(sid, patch) }, end: async (sid, why) => { ended.set(sid, why) }, release: async () => {}, startIdle: async () => {}, log: () => {} },
    })
    expect(out).toMatchObject({ sessions: 0, missing: [SID] })
    expect(ended.get(SID)).toMatch(/carried in batch 1 .* the carry holds batch 2 now/)
    expect(saved.get(SID)?.leaderSwitch?.moved?.records).toBe('missing')
    expect(fs.existsSync(path.join(engineB, 'projects', engineFolderName(home)!, `${SID}.jsonl`))).toBe(false)
    expect(fs.existsSync(carryTargetDir(standby()))).toBe(true)
  }, 30_000)

  it('the batch check and the moves hold the carry\'s lock: a batch committed while the placement waits for it is seen, nothing placed', async () => {
    expect((await carryBatch()).ok).toBe(true)
    const st = { id: 'takeover-l', from: 'machine-a', sourceHome: OLD_HOME, finalBatch: 1, takeover: { record: 1, batch: 1, takenAt: null } } as unknown as TargetState
    const carry = (await takeoverCarry(standby(), st))!
    const home = path.join(root, 'b', 'home')
    fs.mkdirSync(home, { recursive: true })
    const row = { claudeSessionId: SID, cwd: home, archived: false, leaderSwitch: { switchId: st.id, plan: 'move', rel: '', from: { machine: 'machine-a', home: OLD_HOME, cwd: OLD_HOME }, stopped: 'idle', at: new Date().toISOString(), engineFolder: HOME_FOLDER, moved: { machine: 'machine-b', records: 'pending', carry: { standbyDir: standby(), homeFolder: carry.homeFolder, batch: 1 } } } } as unknown as SessionRecord
    const ended = new Map<string, string>()
    const engineB = path.join(root, 'b', 'claude')
    // A batch of the old leader holds the carry's lock (a receive commits under it).
    const target = new StandbyTarget(carryTargetDir(standby()))
    let release!: () => void
    let holding!: () => void
    const held = new Promise<void>((r) => { holding = r })
    const commit = target.locked(async () => { holding(); await new Promise<void>((r) => { release = r }) })
    await held
    let settled = false
    const placing = placeCarriedRecords({
      switchId: st.id, home, standbyDir: standby(), homeFolderFrom: carry.homeFolder, engineDir: engineB, batch: 1,
      deps: { list: async () => [row], save: async () => {}, end: async (sid, why) => { ended.set(sid, why) }, release: async () => {}, startIdle: async () => {}, log: () => {} },
    }).finally(() => { settled = true })
    // It waits for the lock: nothing is placed while the batch holds it.
    await until('the placement to wait', () => settled, 1_000).catch(() => {})
    expect(settled).toBe(false)
    // That batch commits batch 2 (its state, as a commit writes it), then lets go.
    const stateFile = path.join(carryTargetDir(standby()), 'standby.json')
    const state = JSON.parse(fs.readFileSync(stateFile, 'utf8'))
    state.current.batch = 2
    fs.chmodSync(stateFile, 0o600)
    fs.writeFileSync(stateFile, JSON.stringify(state))
    release()
    await commit
    const out = await placing
    expect(out).toMatchObject({ sessions: 0, missing: [SID] })
    expect(ended.get(SID)).toMatch(/the carry holds batch 2 now/)
    expect(fs.existsSync(path.join(engineB, 'projects', engineFolderName(home)!, `${SID}.jsonl`))).toBe(false)
  }, 30_000)

  it('a carry made after the fence (its first batch in flight) is held by the standby folder\'s fence', async () => {
    writeFence(standby(), { id: 'takeover-n', from: 'machine-a', why: 'test' })
    expect(fs.existsSync(carryTargetDir(standby()))).toBe(false)
    const late = await carryBatch().then((o) => JSON.stringify(o), (e: Error) => e.message)
    expect(late).toMatch(/being promoted by takeover takeover-n/)
    dropFence(standby(), 'takeover-n')
    expect((await carryBatch()).ok).toBe(true)
  }, 30_000)

  it('the carry stays fenced past the commit, until the takeover led a while; the copy\'s fence goes at the commit', async () => {
    expect((await carryBatch()).ok).toBe(true)
    writeFence(standby(), { id: 'takeover-h', from: 'machine-a', why: 'test' })
    dropFence(standby(), 'takeover-h', 'copy')
    expect(readFence(standby())).toBeNull()
    expect(readFence(carryTargetDir(standby()))?.id).toBe('takeover-h')
    const ledAt = '2026-11-29T12:00:00.000Z'
    const t = Date.parse(ledAt)
    expect(carryFenceHeld(standby(), { id: 'takeover-h', ledAt }, t + CARRY_FENCE_HOLD_MS - 1)).toBe(true)
    // Another takeover's record leaves it.
    expect(carryFenceHeld(standby(), { id: 'takeover-other', ledAt }, t + CARRY_FENCE_HOLD_MS)).toBe(false)
    expect(readFence(carryTargetDir(standby()))?.id).toBe('takeover-h')
    expect(carryFenceHeld(standby(), { id: 'takeover-h', ledAt }, t + CARRY_FENCE_HOLD_MS)).toBe(false)
    expect(readFence(carryTargetDir(standby()))).toBeNull()
    expect((await carryBatch()).ok).toBe(true)
  }, 30_000)

  it('a carry older than the copy by more than its bound (its batches stopped) gives none: the sessions stay', async () => {
    expect((await carryBatch()).ok).toBe(true)
    // The carry's batch moment, as its target's state names it, set back past the bound.
    const stateFile = path.join(carryTargetDir(standby()), 'standby.json')
    const state = JSON.parse(fs.readFileSync(stateFile, 'utf8'))
    state.current.takenAt = new Date(Date.parse(state.current.takenAt) - CARRY_MAX_BEHIND_MS - 60_000).toISOString()
    fs.chmodSync(stateFile, 0o600)
    fs.writeFileSync(stateFile, JSON.stringify(state))
    expect(await takeoverCarry(standby(), { sourceHome: OLD_HOME })).toBeNull()
  }, 30_000)

  it('a carry with no complete batch, or whose home folder does not show, gives none', async () => {
    fs.mkdirSync(carryTargetDir(standby()), { recursive: true })
    expect(await takeoverCarry(standby(), { sourceHome: OLD_HOME })).toBeNull()
    fs.rmSync(path.join(engine(), 'projects', HOME_FOLDER), { recursive: true })
    await removeTree(carryTargetDir(standby()))
    expect((await carryBatch()).ok).toBe(true)
    expect(await takeoverCarry(standby(), { sourceHome: OLD_HOME })).toBeNull()
  }, 30_000)
})
