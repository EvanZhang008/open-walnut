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
import { carryPlace } from '../../../../src/core/leader/switch/session-carry.js'
import type { TargetState } from '../../../../src/core/leader/switch/flow.js'
import { snapshotTo } from '../../../../src/core/standby/index.js'
import { carryTargetDir, removeTree } from '../../../../src/core/standby/target-files.js'
import { dropFence, readFence } from '../../../../src/core/standby/fence.js'

const SID = '11111111-2222-4333-8444-555555555555'
const SUB_SID = '66666666-7777-4888-8999-aaaaaaaaaaaa'
// The old machine ran its home at /home/u/.open-walnut, a link to /local/home/u/.open-walnut: Claude Code named the
// folders by the real path.
const OLD_HOME = '/home/u/.open-walnut'
const HOME_FOLDER = '-local-home-u--open-walnut'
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
  afterEach(async () => { await removeTree(root) })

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

  it('a carry with no complete batch, or whose home folder does not show, gives none', async () => {
    fs.mkdirSync(carryTargetDir(standby()), { recursive: true })
    expect(await takeoverCarry(standby(), { sourceHome: OLD_HOME })).toBeNull()
    fs.rmSync(path.join(engine(), 'projects', HOME_FOLDER), { recursive: true })
    await removeTree(carryTargetDir(standby()))
    expect((await carryBatch()).ok).toBe(true)
    expect(await takeoverCarry(standby(), { sourceHome: OLD_HOME })).toBeNull()
  }, 30_000)
})
