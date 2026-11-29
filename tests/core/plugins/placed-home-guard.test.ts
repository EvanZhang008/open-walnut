/**
 * The handed-over home stays as it was handed over, even when a placed plugin's own code tries to
 * write it (src/core/plugins/placed-home-guard.ts): every node:fs and fs/promises write entry point,
 * and Bun's, refuses a path under the home (by name, and through a link that leads into it) while a
 * placed plugin's code runs; its reads, its writes anywhere else, and Walnut's own code outside a
 * plugin scope go as before. The home is a temp folder with fake files; it is compared byte for byte.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-placed-home-guard'))

const doors = await import('../../../src/core/leader/switch/doors.js')
const outward = await import('../../../src/core/plugins/outward-send.js')
const guard = await import('../../../src/core/plugins/copy-network-guard.js')
const homeGuard = await import('../../../src/core/plugins/placed-home-guard.js')

const PLUGIN = 'acme-notes'
const bun = (globalThis as { Bun?: { write(d: unknown, x: unknown): Promise<number>; file(p: string): { write(x: unknown): Promise<number>; writer(): unknown; delete(): Promise<void>; unlink(): Promise<void> } } }).Bun
let root: string
let home: string
let elsewhere: string
let link: string
const asPlugin = <T>(fn: () => T): T => outward.runAsPlugin(PLUGIN, fn)
const REFUSED = new RegExp(`${PLUGIN} wrote into the handed-over home \\((\\w+) `)

/** Every file and folder under `dir` with its bytes, mode and times. */
function snapshot(dir: string): string {
  const out: string[] = []
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const p = path.join(d, e.name)
      const st = fs.lstatSync(p)
      out.push(`${path.relative(dir, p)} ${st.mode} ${st.mtimeMs} ${e.isFile() ? fs.readFileSync(p, 'base64') : ''}`)
      if (e.isDirectory()) walk(p)
    }
  }
  walk(dir)
  return out.join('\n')
}

beforeAll(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-home-guard-')))
  home = path.join(root, 'handed-over-home')
  elsewhere = path.join(root, 'own-data')
  fs.mkdirSync(path.join(home, 'secrets', 'plugins'), { recursive: true })
  fs.mkdirSync(path.join(home, 'plugin-data', PLUGIN), { recursive: true })
  fs.writeFileSync(path.join(home, 'config.yaml'), 'version: 1\nplugins:\n  acme-notes:\n    folder: Inbox\n')
  fs.writeFileSync(path.join(home, 'secrets', 'plugins', `${PLUGIN}.json`), '{"note_label":"fake"}\n')
  fs.writeFileSync(path.join(home, 'plugin-data', PLUGIN, 'cursor.json'), '{"at":1}\n')
  fs.mkdirSync(elsewhere)
  link = path.join(root, 'leads-into-home')
  fs.symlinkSync(path.join(home, 'plugin-data'), link)
  doors.installReplicaOutwardSender({ async begin() {}, report() {} })
  guard.guardPluginNetworkOnCopy()
  homeGuard.protectHandedOverHome(home)
})

afterAll(() => {
  homeGuard._forgetProtectedHomesForTesting()
  doors.installReplicaOutwardSender(null)
  doors.holdAccountDoorsUntilLeader(null)
  fs.rmSync(root, { recursive: true, force: true })
})

describe('a placed plugin writing into the handed-over home', () => {
  it('every sync write entry point of node:fs is refused, and the home stays byte for byte', () => {
    const before = snapshot(home)
    const f = (rel: string) => path.join(home, rel)
    const file = f('config.yaml')
    const sync: Array<[string, () => unknown]> = [
      ['writeFileSync', () => fs.writeFileSync(file, 'x')],
      ['appendFileSync', () => fs.appendFileSync(file, 'x')],
      ['openSync', () => fs.openSync(file, 'r+')],
      ['openSync', () => fs.openSync(f('new.txt'), fs.constants.O_CREAT | fs.constants.O_WRONLY)],
      ['createWriteStream', () => fs.createWriteStream(f('stream.txt'))],
      ['renameSync', () => fs.renameSync(file, f('moved.yaml'))],
      ['renameSync', () => fs.renameSync(path.join(elsewhere, 'nothing'), f('in.txt'))],
      ['rmSync', () => fs.rmSync(f('plugin-data'), { recursive: true })],
      ['unlinkSync', () => fs.unlinkSync(file)],
      ['rmdirSync', () => fs.rmdirSync(f('plugin-data'))],
      ['mkdirSync', () => fs.mkdirSync(f('extra'))],
      ['mkdtempSync', () => fs.mkdtempSync(f('tmp-'))],
      ['copyFileSync', () => fs.copyFileSync(path.join(root, 'x'), file)],
      ['cpSync', () => fs.cpSync(elsewhere, f('copied'), { recursive: true })],
      ['symlinkSync', () => fs.symlinkSync('/etc/hosts', f('link'))],
      ['linkSync', () => fs.linkSync(path.join(root, 'x'), f('hard'))],
      ['chmodSync', () => fs.chmodSync(file, 0o777)],
      ['chownSync', () => fs.chownSync(file, process.getuid?.() ?? 0, process.getgid?.() ?? 0)],
      ['utimesSync', () => fs.utimesSync(file, 1, 1)],
      ['truncateSync', () => fs.truncateSync(file, 0)],
      ['lutimesSync', () => fs.lutimesSync(file, 1, 1)],
    ]
    asPlugin(() => {
      for (const [name, call] of sync) expect(call, name).toThrow(new RegExp(`wrote into the handed-over home \\(${name} `))
    })
    expect(snapshot(home)).toBe(before)
  })

  it('every promise and callback write is refused (rejected, or thrown as a bad argument is)', async () => {
    const before = snapshot(home)
    const file = path.join(home, 'config.yaml')
    await asPlugin(async () => {
      await expect(fsp.writeFile(file, 'x')).rejects.toThrow(REFUSED)
      await expect(fs.promises.appendFile(file, 'x')).rejects.toThrow(REFUSED)
      await expect(fsp.open(file, 'w')).rejects.toThrow(REFUSED)
      await expect(fsp.rm(path.join(home, 'plugin-data'), { recursive: true })).rejects.toThrow(REFUSED)
      await expect(fsp.rename(file, path.join(home, 'x'))).rejects.toThrow(REFUSED)
      await expect(fsp.mkdir(path.join(home, 'more'))).rejects.toThrow(REFUSED)
      await expect(fsp.copyFile(path.join(root, 'x'), file)).rejects.toThrow(REFUSED)
      await expect(fsp.chmod(file, 0o600)).rejects.toThrow(REFUSED)
      await expect(fsp.truncate(file)).rejects.toThrow(REFUSED)
      expect(() => fs.writeFile(file, 'x', () => {})).toThrow(REFUSED)
      expect(() => fs.unlink(file, () => {})).toThrow(REFUSED)
      expect(() => fs.open(file, 'a', () => {})).toThrow(REFUSED)
    })
    expect(snapshot(home)).toBe(before)
  })

  it('a link elsewhere that leads into the home is refused too', () => {
    const before = snapshot(home)
    asPlugin(() => {
      expect(() => fs.writeFileSync(path.join(link, PLUGIN, 'cursor.json'), 'x')).toThrow(REFUSED)
      expect(() => fs.mkdirSync(path.join(link, 'new', 'deeper'), { recursive: true })).toThrow(REFUSED)
    })
    expect(snapshot(home)).toBe(before)
  })

  it.skipIf(!bun)('Bun.write and a BunFile\'s write, writer, delete and unlink are refused', async () => {
    const before = snapshot(home)
    const file = path.join(home, 'config.yaml')
    await asPlugin(async () => {
      await expect(bun!.write(file, 'x')).rejects.toThrow(REFUSED)
      await expect(bun!.write(bun!.file(file), 'x')).rejects.toThrow(REFUSED)
      await expect(bun!.file(file).write('x')).rejects.toThrow(REFUSED)
      expect(() => bun!.file(file).writer()).toThrow(REFUSED)
      await expect(bun!.file(file).delete()).rejects.toThrow(REFUSED)
      await expect(bun!.file(file).unlink()).rejects.toThrow(REFUSED)
    })
    expect(snapshot(home)).toBe(before)
  })
})

describe('what still goes', () => {
  it('a placed plugin reads the home, opens it for reading, and writes its own files elsewhere', async () => {
    await asPlugin(async () => {
      expect(fs.readFileSync(path.join(home, 'config.yaml'), 'utf8')).toMatch(/acme-notes/)
      fs.closeSync(fs.openSync(path.join(home, 'config.yaml'), 'r'))
      await (await fsp.open(path.join(home, 'config.yaml'))).close()
      fs.writeFileSync(path.join(elsewhere, 'state.json'), '{}')
      await fsp.mkdir(path.join(elsewhere, 'cache'), { recursive: true })
      fs.renameSync(path.join(elsewhere, 'state.json'), path.join(elsewhere, 'state2.json'))
    })
    expect(fs.existsSync(path.join(elsewhere, 'state2.json'))).toBe(true)
  })

  it('Walnut\'s own code outside a plugin scope is not judged (it never writes the home; this only proves the guard is the plugin scope\'s)', () => {
    const probe = path.join(elsewhere, 'walnut-own.txt')
    fs.writeFileSync(probe, 'x')
    expect(homeGuard.inHandedOverHome(path.join(home, 'config.yaml'))).toBe(true)
    expect(homeGuard.inHandedOverHome(probe)).toBe(false)
  })

  it('with no leader-counted sender (the leader, a copy, the experiment off) nothing is refused', () => {
    const scratch = path.join(root, 'off-home')
    fs.mkdirSync(scratch)
    homeGuard.protectHandedOverHome(scratch)
    doors.installReplicaOutwardSender(null)
    try {
      asPlugin(() => fs.writeFileSync(path.join(scratch, 'a.txt'), 'x'))
      expect(fs.readFileSync(path.join(scratch, 'a.txt'), 'utf8')).toBe('x')
    } finally {
      doors.holdAccountDoorsUntilLeader(null)
      doors.installReplicaOutwardSender({ async begin() {}, report() {} })
    }
  })
})

describe('the parts', () => {
  it('an open flag writes when it says so, as a string or as O_ bits', () => {
    for (const f of ['w', 'wx', 'a', 'a+', 'r+', 'w+']) expect(homeGuard.flagWrites(f), f).toBe(true)
    for (const f of ['r', 'rs', undefined, fs.constants.O_RDONLY]) expect(homeGuard.flagWrites(f), String(f)).toBe(false)
    expect(homeGuard.flagWrites(fs.constants.O_WRONLY | fs.constants.O_APPEND)).toBe(true)
  })
})
