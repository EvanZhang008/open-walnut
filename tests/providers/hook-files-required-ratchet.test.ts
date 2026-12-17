/**
 * Ratchet: a session's hooks reach a host's Walnut server in one form only, each long hook a string
 * or a file of its own (hook-files.ts), so no hook shares a ceiling with the others; and a server
 * from before that form (no 'hook-files-v1') gets no session start and no new spawn template from the
 * leader, instead of one with its hooks squeezed into a single 120 KB string or left out.
 *
 * 2026-12-17: the packed form for such a server was the ceiling of every hook of every team. A hook's
 * program grew by 3 KB packed, took the string past its budget, and main went red for the next hook
 * change: the tests that measured it start a host server, so the land that grew the hook ran none.
 * This file builds templates and reads source text, nothing else, so every land runs it.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import * as hookFiles from '../../src/providers/hook-files.js'
import { compactHookArgs, HOOK_FILES_CAPABILITY } from '../../src/providers/hook-files.js'
import { buildHostSpawnTemplate, buildRoutineSpawnTemplate, pushHostSpawnTemplate, pushRoutineSpawnTemplate } from '../../src/providers/spawn-template.js'
import { HOOK_ROOM_CHARS } from '../helpers/hook-room.js'

const ROOT = path.resolve(import.meta.dirname, '../..')
const read = (file: string) => fs.readFileSync(path.join(ROOT, file), 'utf8')

const TEMPLATES = {
  ask: () => buildHostSpawnTemplate({ home: os.tmpdir(), hostKey: 'marina', cwd: os.tmpdir(), env: {}, now: 1 }),
  routine: () => buildRoutineSpawnTemplate({ home: os.tmpdir(), hostKey: 'marina', env: {}, now: 1 }),
}

describe('a spawn template as a host gets it', () => {
  it.each(Object.keys(TEMPLATES) as Array<keyof typeof TEMPLATES>)('%s: every string fits one template string, each long hook in its own', (use) => {
    const sent = compactHookArgs(TEMPLATES[use]().argv).filter((a): a is string => typeof a === 'string')
    const texts = sent.filter((_, i) => sent[i - 1] === hookFiles.HOOK_FILE_FLAG)
    expect(texts.length).toBeGreaterThan(8)
    // The largest first: a failure names the hook that outgrew a string of its own.
    const largest = [...sent].sort((a, b) => b.length - a.length).slice(0, 4).map((a) => `${a.length} ${a.split('\n')[0].slice(0, 70)}`)
    for (const a of sent) expect(a.length, `the largest strings of ${HOOK_ROOM_CHARS} characters each:\n${largest.join('\n')}`).toBeLessThan(HOOK_ROOM_CHARS)
    // The settings hold no long hook: only short calls and the names of the files.
    const settings = sent[sent.indexOf('--settings') + 1]
    expect(settings.length).toBeLessThan(HOOK_ROOM_CHARS / 4)
  })
})

/** A host's Walnut server that can start runs of its own and has everything but `without`. */
function hostWithout(without: string) {
  const sent: string[] = []
  const needs: string[] = []
  return {
    sent, needs,
    hasCapability: (cap: string) => cap !== without,
    noteCapabilityNeed: (cap: string) => { needs.push(cap) },
    send: async (cmd: string) => { sent.push(cmd); return { ok: true } },
  }
}

describe(`a host's Walnut server from before hook files (no '${HOOK_FILES_CAPABILITY}')`, () => {
  it('gets no new ask template: nothing is sent, and the need is noted so it updates past the gap', async () => {
    const host = hostWithout(HOOK_FILES_CAPABILITY)
    expect(await pushHostSpawnTemplate(host, { home: os.tmpdir(), hostKey: 'marina', cwd: os.tmpdir() })).toBe(false)
    expect(host.sent).toEqual([])
    expect(host.needs).toEqual([HOOK_FILES_CAPABILITY])
  })

  it('gets no new routine template: nothing is sent, and the need is noted', async () => {
    const host = hostWithout(HOOK_FILES_CAPABILITY)
    expect(await pushRoutineSpawnTemplate(host, { home: os.tmpdir(), hostKey: 'marina' })).toBeNull()
    expect(host.sent).toEqual([])
    expect(host.needs).toEqual([HOOK_FILES_CAPABILITY])
  })

  it('gets no session start: the one place a start goes out refuses it by the need, with how the host updates', () => {
    const src = read('src/providers/daemon-connection.ts')
    // The refusal, before the only sendOnce of a start (sendResending): tests/providers/daemon-connection-start-arg-refs.test.ts runs it.
    const refusal = "if (cmd === 'start' && conn.capabilitiesKnown && !needCapability(conn, HOOK_FILES_CAPABILITY)) return Promise.reject(new Error(conn.startNeedsNewerServer()))"
    const at = src.indexOf(refusal)
    expect(at).toBeGreaterThan(0)
    expect(src.indexOf('return conn.sendOnce(cmd, params, budget)', at) - at).toBeLessThan(refusal.length + 40)
    // No other call hands a command to a link's socket: every start passes the refusal.
    expect(src.match(/\.sendOnce\(/g)).toHaveLength(1)
  })

  it('is asked to update by a template push too: both objects the pushes get in production carry the link\'s noteCapabilityNeed', () => {
    const src = read('src/providers/daemon-connection.ts')
    // The routine push's own object, and the host server handle the ask push gets (core/host-server/manager.ts).
    expect(src).toContain('{ hasCapability: (cap) => this.hasCapability(cap), noteCapabilityNeed: (cap) => this.noteCapabilityNeed(cap), send: (cmd, params, timeoutMs) => this.send(cmd, params, timeoutMs) },')
    const handle = src.slice(src.indexOf('  hostServerHandle() {'))
    expect(handle.slice(0, handle.indexOf('\n  }\n'))).toContain('noteCapabilityNeed: (cap: string) => conn.noteCapabilityNeed(cap),')
    // Every push in src gets one of the two.
    const files = (fs.readdirSync(path.join(ROOT, 'src'), { recursive: true }) as string[]).filter((f) => /\.ts$/.test(f)).map((f) => path.join('src', f))
    const callers = files.filter((f) => /await push(Host|Routine)SpawnTemplate\(/.test(read(f)))
    expect(callers.sort()).toEqual(['src/core/host-server/manager.ts', 'src/providers/daemon-connection.ts'])
    // manager.ts hands on the handle it was given, whole.
    expect(read('src/core/host-server/manager.ts')).toMatch(/await pushHostSpawnTemplate\(host, /)
  })
})

describe('the one form', () => {
  it('hook-files.ts has no way to put the long hooks back into one settings string', () => {
    // packHookArgs, startParamsFor and hookArgsFor chose the packed form by the daemon; a new one of their kind brings the ceiling back.
    expect(Object.keys(hookFiles).sort()).toEqual(['HOOK_FILES_CAPABILITY', 'HOOK_FILE_FLAG', 'HOOK_FILE_MIN_CHARS', 'HOOK_FILE_TOKEN', 'compactHookArgs', 'packedHookCommand'])
  })

  it('nothing in src packs a hook but the engine guard that must hide its text from a process list', () => {
    const files = (fs.readdirSync(path.join(ROOT, 'src'), { recursive: true }) as string[]).filter((f) => /\.ts$/.test(f)).map((f) => path.join('src', f))
    const users = files.filter((f) => f !== 'src/providers/hook-files.ts' && /\bpackedHookCommand\(/.test(read(f)))
    expect(users).toEqual(['src/providers/acp-transcript-guard.ts'])
  })
})

/** Test sources as code, read once: block comments and whole-line comments taken out, so a word in a comment counts for nothing. */
let sources: Array<{ file: string; code: string }> | null = null
function testSources(): Array<{ file: string; code: string }> {
  if (sources) return sources
  const files = (fs.readdirSync(path.join(ROOT, 'tests'), { recursive: true }) as string[])
    .filter((f) => /\.(ts|mts|mjs|cjs)$/.test(f) && !f.split(path.sep).includes('node_modules'))
    .map((f) => path.join('tests', f))
  sources = files.map((file) => ({ file, code: read(file).replace(/^\s*\/\*[\s\S]*?\*\//gm, '').replace(/^\s*\/\/.*$/gm, '') }))
  return sources
}
const STARTS = /case\s+['"]start['"]\s*:|cmd(?:\.cmd)?\s*===\s*['"]start['"]/
/** A daemon's capability list: one of the two lists in src, or a quoted capability name ('<name>-v1'). */
const DAEMON_LIST = /(?:REQUIRED|ADVERTISED)_DAEMON_CAPABILITIES|['"][a-z.-]+-v\d+['"]/
/** What a hello's list names to say the server has hook files. */
const HAS_HOOK_FILES = /ADVERTISED_DAEMON_CAPABILITIES|HOOK_FILES_CAPABILITY|['"]hook-files-v1['"]/
/** What a test names to expect the refusal. */
const EXPECTS_REFUSAL = /startNeedsNewerServer|too old to run a session's safety hooks/
/** The text a `capabilities:` key holds, up to the end of its value (its list or call). */
const LIST_ROOM = 240

// 2026-12-17 (main CI run 50079719442): two e2e files still started sessions on a server without hook
// files after the leader stopped doing that, and nothing in a land runs them. The inbox item harness
// answered hello with the required list only, so every task start of its four restart tests was
// refused; the new-leader-old-host file expected a session of its own to run on the 1fe1fd194 daemon.
describe('a test\'s host server meets the start refusal', () => {
  it('every stand-in that says what it has and takes a start says it has hook files, or expects the refusal', () => {
    // A stand-in takes a start and answers hello with a daemon's capability list (a server with no hello
    // is not known to be old, and gets the start). Each such list is read on its own: a file with two.
    const lists = testSources().flatMap(({ file, code }) => !STARTS.test(code) || !/\bhello\b/.test(code) ? [] : [...code.matchAll(/\bcapabilities\s*:/g)]
      .map((m) => ({ file, code, list: code.slice(m.index!, m.index! + LIST_ROOM) }))
      .filter(({ list }) => DAEMON_LIST.test(list)))
    expect([...new Set(lists.map((l) => l.file))]).toEqual(expect.arrayContaining(['tests/e2e/helpers/inbox-item-process-harness.ts', 'tests/helpers/mock-daemon.ts']))
    const without = lists.filter(({ code, list }) => !HAS_HOOK_FILES.test(list) && !EXPECTS_REFUSAL.test(code)).map((l) => `${l.file}: ${l.list.split('\n')[0]}`)
    expect(without, 'these answer hello without hook-files-v1 and take a start, which the leader refuses: list HOOK_FILES_CAPABILITY or expect startNeedsNewerServer').toEqual([])
  })

  it('every test that runs a build from before hook files as the host and starts a session there expects the refusal', () => {
    // The old build's own daemon (v1-daemon-sources.ts oldBuildTree), under any name the tree was given.
    const oldHosts = testSources().filter(({ code }) => {
      const names = [...code.matchAll(/(\w+)\s*=[^;\n]*\boldBuildTree\(\)/g)].map((m) => m[1])
      return names.some((n) => new RegExp(`path\\.join\\(\\s*${n}\\s*,\\s*['"]src/providers/daemon-standalone\\.ts['"]`).test(code))
    })
    const starting = oldHosts.filter(({ code }) => /\bRemoteSessionManager\b|send\(\s*['"]start['"]/.test(code))
    expect(starting.map((s) => s.file)).toContain('tests/e2e/one-service-new-leader-old-host-e2e.test.ts')
    expect(starting.filter(({ code }) => !EXPECTS_REFUSAL.test(code)).map((s) => s.file), 'these start a session from this tree on the old build, which has no hook files: expect the refusal').toEqual([])
  })
})
