/**
 * The Electron app's side of its Swift helper (desktop/electron/src/native.ts), against a fake
 * helper: a small Node program that reads and writes the same lines. The Swift side of the lines
 * is tests/desktop/electron-helper-tests.swift. The source checks at the end hold what only the
 * wiring can break.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { dictationState, menuAccelerator } from '../../desktop/electron/src/dictation-state'
import { makeHelper, type Helper, type HelperOptions } from '../../desktop/electron/src/native'

const ROOT = path.resolve(import.meta.dirname, '../..')
const read = (rel: string): string => fs.readFileSync(path.join(ROOT, rel), 'utf8')

const FAKE = `
const say = (o) => process.stdout.write(JSON.stringify(o) + '\\n')
const heard = []
let deaf = false
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  if (deaf) return
  const { id, op, body } = JSON.parse(line)
  heard.push(op)
  if (op === 'echo') say({ id, value: body })
  else if (op === 'heard') say({ id, value: { heard, pid: process.pid } })
  else if (op === 'refuse') say({ id, error: 'no such thing' })
  else if (op === 'die') process.exit(3)
  else if (op === 'silent') { /* this one is never answered; the next are */ }
  else if (op === 'hang') deaf = true
  else if (op === 'pieces') {
    const text = JSON.stringify({ event: 'state', chord: 'caf\\u00e9' }) + '\\nnot json\\n' + JSON.stringify({ event: 'log', name: 'said', fields: { a: '1' } }) + '\\n' + JSON.stringify({ id, value: 'end' }) + '\\n'
    const bytes = Buffer.from(text)
    const cut = bytes.indexOf(0xc3) + 1
    process.stdout.write(bytes.subarray(0, cut))
    setTimeout(() => process.stdout.write(bytes.subarray(cut)), 30)
  } else say({ id, value: null })
}).on('close', () => { require('node:fs').appendFileSync(process.argv[2], 'closed\\n'); process.exit(0) })
`

let dir = ''
let ends = ''
const made: Helper[] = []
let logs: Array<[string, Record<string, unknown> | undefined]> = []
let events: Array<[string, Record<string, unknown>]> = []

beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-native-'))
  fs.writeFileSync(path.join(dir, 'fake.cjs'), FAKE)
})
afterEach(() => { for (const h of made.splice(0)) h.stop(); logs = []; events = [] })
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }))

function helper(over: Partial<HelperOptions> = {}): Helper {
  ends = path.join(dir, `ends-${made.length}-${Date.now()}`)
  const h = makeHelper({
    command: process.execPath, args: [path.join(dir, 'fake.cjs'), ends],
    log: (event, fields) => { logs.push([event, fields]) },
    onEvent: (event, fields) => { events.push([event, fields]) },
    greeting: () => [{ op: 'port', body: 3456 }, { op: 'arm', body: { on: false } }],
    deadlineMs: 20_000, restartMs: [20, 40, 60], ...over,
  })
  made.push(h)
  return h
}
const logged = (name: string): number => logs.filter(([n]) => n === name).length
async function until(what: () => boolean | Promise<boolean>): Promise<void> {
  const end = Date.now() + 20_000
  while (!await what()) {
    if (Date.now() > end) throw new Error(`never: ${what}`)
    await new Promise((r) => setTimeout(r, 10))
  }
}

describe('the helper', { timeout: 60_000 }, () => {
  it('starts at the first question, not before, and hears the greeting first', async () => {
    const h = helper()
    h.tell('arm', { on: true })
    expect(logged('helper_started')).toBe(0)
    expect(await h.ask('heard')).toMatchObject({ heard: ['port', 'arm', 'heard'] })
    expect(logged('helper_started')).toBe(1)
  })

  it('gives each question its own answer, and a refusal as an error with its words', async () => {
    const h = helper()
    const all = await Promise.allSettled([h.ask('echo', { text: 'a\nb' }), h.ask('refuse'), h.ask('echo', [1])])
    expect(all[0]).toEqual({ status: 'fulfilled', value: { text: 'a\nb' } })
    expect((all[1] as PromiseRejectedResult).reason.message).toBe('no such thing')
    expect(all[2]).toEqual({ status: 'fulfilled', value: [1] })
  })

  it('reads lines that come in pieces, a letter cut in two included, and passes over one it cannot read', async () => {
    const h = helper()
    expect(await h.ask('pieces')).toBe('end')
    expect(events).toEqual([['state', { chord: 'caf\u00e9' }]])
    expect(logs).toContainEqual(['said', { a: '1' }])
    expect(logged('helper_line_unread')).toBe(1)
  })

  it('a question with no answer fails at its deadline, and a helper that still answers stays', async () => {
    const h = helper()
    const { pid } = await h.ask('heard') as { pid: number }
    await expect(h.ask('silent', undefined, 50)).rejects.toThrow('did not answer in time')
    // The app asked it `ping` at that moment, and it answered.
    expect(await h.ask('heard')).toMatchObject({ pid, heard: expect.arrayContaining(['ping']) })
    expect(logged('helper_died')).toBe(0)
  })

  it('a helper that hangs is ended and a kept one is started again', async () => {
    const h = helper({ deadlineMs: 1500 })
    h.keep(true)
    const { pid } = await h.ask('heard', undefined, 20_000) as { pid: number }
    await expect(h.ask('hang', undefined, 50)).rejects.toThrow()
    await until(() => logged('helper_started') === 2)
    expect((await h.ask('heard', undefined, 20_000) as { pid: number }).pid).not.toBe(pid)
    await until(() => { try { process.kill(pid, 0); return false } catch { return true } })
  })

  it('what waited when it died fails at once, and an unkept one stays down until asked again', async () => {
    const h = helper()
    await expect(Promise.all([h.ask('silent'), h.ask('die')])).rejects.toThrow('stopped')
    expect([logged('helper_died'), logged('helper_restarting'), logged('helper_started')]).toEqual([1, 0, 1])
    expect(await h.ask('echo', 1)).toBe(1)
    expect(logged('helper_started')).toBe(2)
  })

  it('a kept one that keeps dying is given up after its waits, and comes back when asked', async () => {
    const h = helper()
    h.keep(true)
    for (let n = 1; n <= 4; n++) {
      await until(() => logged('helper_started') === n)
      await h.ask('die').catch(() => {})
    }
    await until(() => logged('helper_given_up') === 1)
    expect(logs.filter(([n]) => n === 'helper_restarting').map(([, f]) => f?.inMs)).toEqual([20, 40, 60])
    expect(logged('helper_started')).toBe(4)
    expect(await h.ask('heard')).toMatchObject({ heard: ['port', 'arm', 'heard'] })
  })

  it('a program that is not there is an error, never a crash', async () => {
    const h = helper({ command: path.join(dir, 'missing') })
    await expect(h.ask('echo')).rejects.toThrow('stopped')
    expect(logs.find(([n]) => n === 'helper_died')?.[1]).toMatchObject({ why: expect.stringContaining('ENOENT') })
  })

  it('ends some time after the last question, by its closed input; a kept one stays', async () => {
    const h = helper({ idleMs: 100 })
    const end = ends
    h.keep(true)
    const { pid } = await h.ask('heard') as { pid: number }
    // Another one, not kept and asked later, is the clock: it has ended, the kept one has not.
    const other = helper({ idleMs: 100 })
    await other.ask('echo')
    await until(() => logged('helper_ended_unused') === 1)
    expect(await h.ask('heard')).toMatchObject({ pid })
    logs = []
    h.keep(false)
    await until(() => fs.existsSync(end) && fs.readFileSync(end, 'utf8') === 'closed\n')
    expect(logged('helper_ended_unused')).toBe(1)
    expect(logged('helper_died')).toBe(0)
  })

  it('ends with the app: what waits fails, nothing is started again', async () => {
    const h = helper()
    h.keep(true)
    await h.ask('echo')
    const waiting = expect(h.ask('silent')).rejects.toThrow('quitting')
    h.stop()
    await waiting
    await until(() => fs.existsSync(ends))
    await expect(h.ask('echo')).rejects.toThrow('quitting')
    h.keep(true)
    expect(logged('helper_started')).toBe(1)
  })
})

describe('the Dictation menu', () => {
  it('shows what the helper said, and what a new Mac has for the rest', () => {
    expect(dictationState(undefined)).toEqual({ chord: 'Cmd+Ctrl+Alt+D', doubleTapFn: false, typeIntoApp: true, copyToClipboard: true, polish: false })
    expect(dictationState({ chord: 'F5', polish: true, typeIntoApp: 'no', armed: true })).toEqual({ chord: 'F5', doubleTapFn: false, typeIntoApp: true, copyToClipboard: true, polish: true })
  })

  it('writes the key as Electron reads one, and shows none it cannot write', () => {
    for (const same of ['Cmd+Ctrl+Alt+D', 'F5', 'Ctrl+Space', 'Cmd+Shift+Up', 'Cmd+Alt+=', 'Cmd+Alt+/']) expect(menuAccelerator(same)).toBe(same)
    for (const none of ['', 'F21', 'Hyper+D', 'Cmd+Ctrl+\u00e9', 'Cmd+']) expect(menuAccelerator(none), none).toBeUndefined()
  })
})

describe('the two sides agree', () => {
  const swift = read('desktop/electron/native/helper/main.swift')
  const ts = read('desktop/electron/src/dictation.ts') + read('desktop/electron/src/native.ts')

  it('the app asks only what the helper answers', () => {
    const answered = [...swift.slice(swift.indexOf('switch request.op'), swift.indexOf('private func arm')).matchAll(/case "([\w-]+)":/g)].map((m) => m[1]!)
    const asked = [...ts.matchAll(/(?:\.ask|\.tell|tellFromMenu|send\(r,)\(?\s*'([\w-]+)'|\bop: '([\w-]+)'/g)].map((m) => (m[1] ?? m[2])!)
    expect(new Set(asked)).toEqual(new Set(['port', 'arm', 'choice', 'toggle', 'dictation', 'sign-in', 'state', 'ping']))
    for (const op of asked) expect(answered, op).toContain(op)
  })

  it('every choice in the menu is one the helper takes and tells', () => {
    for (const name of Object.keys(dictationState(null))) {
      expect(swift, name).toContain(`"${name}": `)
      if (name !== 'chord') { expect(swift).toContain(`case "${name}":`); expect(ts).toContain(`'${name}')`) }
    }
  })

  it('every choice dictation keeps is carried over from the installed app', () => {
    const src = read('desktop/GlobalDictation.swift')
    const keys = /static let choiceKeys = \[([^\]]*)\]/.exec(src)![1]!
    const kept = [...src.matchAll(/forKey: ("dictation\w+"|\w+Key)/g)].map((m) => m[1]!)
    expect(kept.length).toBeGreaterThan(5)
    for (const k of kept) expect(keys).toContain(k)
    expect(keys).toContain('DictationShortcut.defaultsKey')
  })

  it('a test copy takes no key, opens no microphone and asks nothing', () => {
    expect(swift).toMatch(/let wanted = on && !quiet/)
    expect(swift).toMatch(/case "toggle":\s+guard armed else/)
    expect(swift).toMatch(/case "choice":\s+guard !quiet,/)
    expect(swift).toMatch(/case "sign-in":\s+guard !quiet else/)
    expect(read('desktop/electron/src/dictation.ts')).toContain('arm(!running && !BACKGROUND)')
  })

  it('the launcher has every mode the installed app has, before Electron is loaded', () => {
    const modes = (src: string): string[] => [...src.matchAll(/^ *(run\w+IfRequested)\(\)/gm)].map((m) => m[1]!)
    const launcher = read('desktop/electron/native/launcher/main.swift')
    expect(modes(read('desktop/main.swift')).length).toBeGreaterThanOrEqual(4)
    // The last one is the Electron app's own (AppCore.swift): the Swift app needs no program beside it.
    expect(modes(launcher)).toEqual([...modes(read('desktop/main.swift')), 'runAppCoreIfRequested'])
    expect(launcher.lastIndexOf('IfRequested()')).toBeLessThan(launcher.indexOf('dlopen('))
  })

  it('no other program reaches the app through its launch: the preview has no modes and passes no switches on', () => {
    const launcher = read('desktop/electron/native/launcher/main.swift')
    const pack = read('desktop/electron/package-mac.mjs')
    expect(launcher).toMatch(/if says\("WalnutServerModes"\) \{\n {4}run/)
    expect(launcher).toContain('says("WalnutTestCopy") ? CommandLine.argc : 1')
    expect(launcher).toContain('says("WalnutTestCopy") ? ProcessInfo.processInfo.environment["WALNUT_TEST_SWITCHES"] ?? "" : ""')
    expect(pack).toContain('WalnutServerModes: replacesInstalledApp || !!testId')
    expect(pack).toContain('WalnutTestCopy: !!testId')
    expect(pack).toContain('...(testId ? { LSUIElement: true } : {})')
    for (const off of ['RunAsNode', 'EnableNodeOptionsEnvironmentVariable', 'EnableNodeCliInspectArguments']) expect(pack).toContain(`FuseV1Options.${off}]: false`)
    for (const on of ['OnlyLoadAppFromAsar', 'EnableEmbeddedAsarIntegrityValidation']) expect(pack).toContain(`FuseV1Options.${on}]: true`)
  })

  it('the build compiles Swift files that are there, and each is signed before what holds it', () => {
    const build = read('desktop/electron/native/build-native.sh')
    for (const [, name] of build.matchAll(/"\$SWIFT\/([\w-]+\.swift)"/g)) expect(fs.existsSync(path.join(ROOT, 'desktop', name!)) || fs.existsSync(path.join(ROOT, 'src/data', name!)), name).toBe(true)
    for (const [, name] of build.matchAll(/"\$HERE\/((?:helper|launcher)\/\w+\.swift)"/g)) expect(fs.existsSync(path.join(ROOT, 'desktop/electron/native', name!)), name).toBe(true)
    const finish = read('desktop/electron/finish-mac.sh')
    expect(finish.indexOf('Walnut Dictation.app"')).toBeGreaterThan(0)
    expect(finish.indexOf('Walnut Dictation.app"')).toBeLessThan(finish.indexOf('launcher.entitlements" "$APP"'))
  })
})
