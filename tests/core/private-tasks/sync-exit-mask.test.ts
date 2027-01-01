/**
 * A task's note and summary at the sync exit (src/core/private-tasks/sync-exit-mask.ts, experiment
 * sync_masks_credentials). Walnut keeps them as a person or an agent wrote them; a service others read
 * gets them with codes and passwords masked, a service only the user reads gets them whole, and a
 * masked line that comes back (a pull, a plugin's write) never replaces the local words.
 *
 * The guard: every write method of a plugin's sync that carries a task is called through the guard
 * with a task whose note and summary hold a password, and no argument the plugin receives holds it.
 * A new write method that takes a task, or a new place where a plugin's text becomes a task's note,
 * fails here until it is placed. A masked line that comes back and cannot be traced to exactly one local
 * line leaves the local text whole. All values are invented.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-test-sync-exit-mask'))

let config: Record<string, unknown> = {}
vi.mock('../../../src/core/config-manager.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/core/config-manager.js')>()),
  getConfig: async () => config,
}))

import { guardSync, setSyncGuardHooksForTest, SYNC_METHOD_DOORS, TASK_ARG_METHODS } from '../../../src/core/private-tasks/sync-guard.js'
import { buildExitViews, exitMaskedTask, exitMaskedText, exitRuleRuns, restoreExitEcho } from '../../../src/core/private-tasks/sync-exit-mask.js'
import { HERE_ONLY_FIELDS } from '../../../src/core/private-tasks/sync-task-fields.js'
import { WALNUT_HOME } from '../../../src/constants.js'
import { cleanHeldFor } from '../../../src/core/private-tasks/exit-clean-kept.js'
import { keepLocalText } from '../../../src/core/pulled-patch.js'
import type { IntegrationSync } from '../../../src/core/integration-types.js'
import type { Task } from '../../../src/core/types.js'

const ROOT = path.resolve(__dirname, '../../..')
const PASSWORD = ['Qz7', '#vR2', '!mk'].join('')
const CODE = ['48', '2913'].join('')
const SVC = 'team-tracker'

const NOTE = `Setup steps\nwifi password: ${PASSWORD}\ndone`
const SUMMARY = `Signed in with code ${CODE} and finished`
const LOG = `Asked for the door\n${CODE}\nOpened it`

function task(): Task {
  return { id: 't-exit', source: SVC, title: 'Set up the room', description: 'Get the room ready', note: NOTE, summary: SUMMARY, conversation_log: LOG } as Task
}

function setConfig(opts: { experiment: boolean; check: boolean }): void {
  config = {
    experimental: { sync_masks_credentials: opts.experiment },
    private_tasks: { providers: { [SVC]: { check: opts.check, words: [], ai: false } } },
  }
}

/** A plugin's sync that keeps every argument it is handed, behind the guard every registered plugin gets. */
function recordingSync(): { guarded: Record<string, (...a: unknown[]) => Promise<unknown>>; calls: Array<{ method: string; args: unknown[] }> } {
  const calls: Array<{ method: string; args: unknown[] }> = []
  const raw = new Proxy({}, {
    get: (_t, prop) => (typeof prop === 'symbol' ? undefined : async (...args: unknown[]) => { calls.push({ method: String(prop), args: structuredClone(args) }); return null }),
  }) as IntegrationSync
  return { guarded: guardSync(SVC, raw) as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>, calls }
}

/** Every write method that carries a task, each with the arguments its kind takes. */
function writeCalls(t: Task): Array<[string, unknown[]]> {
  return [...TASK_ARG_METHODS]
    .filter((m) => (SYNC_METHOD_DOORS as Record<string, string>)[m] === 'write')
    .map((m) => [m, m === 'updateNote' ? [t, t.note] : m === 'updateSummary' ? [t, t.summary] : m === 'updateConversationLog' ? [t, t.conversation_log] : [t, t]])
}

beforeEach(() => {
  setSyncGuardHooksForTest({ readWords: async () => [], onStop: () => {}, modelCheck: false })
})

afterEach(() => {
  setSyncGuardHooksForTest(null)
  config = {}
})

describe('the sync exit', () => {
  it('a service others read gets no code or password from any write that carries a task', async () => {
    setConfig({ experiment: true, check: true })
    const { guarded, calls } = recordingSync()
    const writes = writeCalls(task())
    expect(writes.map(([m]) => m)).toEqual(expect.arrayContaining(['createTask', 'pushTask', 'updateNote', 'updateSummary', 'updateConversationLog']))
    for (const [m, args] of writes) await guarded[m](...args)
    expect(calls.map((c) => c.method).sort()).toEqual(writes.map(([m]) => m).sort())
    for (const c of calls) {
      const sent = JSON.stringify(c.args)
      expect(sent, c.method).not.toContain(PASSWORD)
      expect(sent, c.method).not.toContain(CODE)
    }
    const pushed = calls.find((c) => c.method === 'pushTask')!.args[0] as Task
    expect(pushed.note).toBe('Setup steps\nwifi password: •••\ndone')
    expect(pushed.summary).toBe('Signed in with code ••• and finished')
    // A line that is nothing but a code is masked too, and the lines stay where they are.
    expect(pushed.conversation_log).toBe('Asked for the door\n•••\nOpened it')
    // The rest of the task goes as it is.
    expect(pushed.title).toBe('Set up the room')
    expect(pushed.description).toBe('Get the room ready')
    expect(calls.find((c) => c.method === 'updateNote')!.args[1]).toBe('Setup steps\nwifi password: •••\ndone')
  })

  it("the task Walnut keeps is not changed, and what the plugin writes on its copy (its remote ids) reaches it", async () => {
    setConfig({ experiment: true, check: true })
    const calls: string[] = []
    const raw = {
      async pushTask(t: Task) { calls.push(t.note ?? ''); t.ext = { [SVC]: { id: 'remote-1' } } },
    } as unknown as IntegrationSync
    const t = task()
    await (guardSync(SVC, raw) as unknown as { pushTask(t: Task): Promise<void> }).pushTask(t)
    expect(calls[0]).not.toContain(PASSWORD)
    expect(t.note).toBe(NOTE)
    expect(t.summary).toBe(SUMMARY)
    expect(t.ext).toEqual({ [SVC]: { id: 'remote-1' } })
    const plain = { ...task(), note: 'nothing secret', summary: '', conversation_log: '' }
    expect(exitMaskedTask(plain)).toBe(plain)
  })

  it('a line that is nothing but a code or a password goes out as the mask', () => {
    expect(exitMaskedText(`steps\n${CODE}\n${PASSWORD}\ndone`)).toBe('steps\n•••\n•••\ndone')
  })

  it('a service only the user reads, or the experiment off: the words go as written', async () => {
    for (const opts of [{ experiment: true, check: false }, { experiment: false, check: true }]) {
      setConfig(opts)
      const { guarded, calls } = recordingSync()
      await guarded.pushTask(task())
      await guarded.updateNote(task(), NOTE)
      expect((calls[0].args[0] as Task).note, JSON.stringify(opts)).toBe(NOTE)
      expect((calls[0].args[0] as Task).summary, JSON.stringify(opts)).toBe(SUMMARY)
      expect(calls[1].args[1], JSON.stringify(opts)).toBe(NOTE)
    }
  })
})

describe('what comes back from the service', () => {
  const echoes = { exitEchoes: true }

  it('a pulled note, summary and log that echo the masked copy keep the local words', () => {
    const local = task()
    const echo = exitMaskedTask(local)
    const kept = keepLocalText({ note: echo.note, summary: echo.summary, conversation_log: echo.conversation_log }, local, echoes)
    expect(kept.note).toBe(NOTE)
    expect(kept.summary).toBe(SUMMARY)
    expect(kept.conversation_log).toBe(LOG)
  })

  it('an edit made on the service keeps its words; the masked line it left alone gets the local line back', () => {
    const local = task()
    const pulled = 'Setup steps, edited there\nwifi password: •••\ndone\nA new line'
    expect(keepLocalText({ note: pulled }, local, echoes).note).toBe(`Setup steps, edited there\nwifi password: ${PASSWORD}\ndone\nA new line`)
  })

  it('a value on the line after its name is traced by the mask that went out', () => {
    const note = `intro\npassword:\n${PASSWORD}\nend`
    const sent = exitMaskedText(note)
    expect(sent).not.toContain(PASSWORD)
    const edited = sent.replace('intro', 'intro edited')
    expect(restoreExitEcho(edited, note)).toBe(`intro edited\npassword:\n${PASSWORD}\nend`)
  })

  it('edits made on the service around lines that mask alike, bare codes or a key block are taken; the hidden lines keep their words', () => {
    // Two local lines that mask alike, each traced by its place.
    const twins = `password: ${PASSWORD}\npassword: ${PASSWORD}x`
    const twinsSent = exitMaskedText(twins)
    expect(twinsSent).toBe('password: •••\npassword: •••')
    expect(restoreExitEcho(twinsSent, twins)).toBe(twins)
    expect(restoreExitEcho(`intro\n${twinsSent}\nmore`, twins)).toBe(`intro\n${twins}\nmore`)
    // Two bare lines.
    const bare = `codes\n${CODE}\n${PASSWORD}\nend`
    const bareSent = exitMaskedText(bare)
    expect(bareSent).toBe('codes\n•••\n•••\nend')
    expect(restoreExitEcho(bareSent.replace('end', 'end, checked'), bare)).toBe(`codes\n${CODE}\n${PASSWORD}\nend, checked`)
    // A key block the mask took whole, lines and all.
    const begin = ['-----BEGIN', 'RSA PRIVATE KEY-----'].join(' ')
    const end = ['-----END', 'RSA PRIVATE KEY-----'].join(' ')
    const block = `a1\n${begin}\nMIIEpAIBAAKCAQEAx9Zt\nQm4Rr8sVb2Lw7Kp\n${end}\nb`
    const blockSent = exitMaskedText(block)
    expect(blockSent).not.toContain('MIIEpAIBAAKCAQEAx9Zt')
    expect(blockSent.split('\n').length).toBeLessThan(block.split('\n').length)
    expect(restoreExitEcho(blockSent, block)).toBe(block)
    expect(restoreExitEcho(blockSent.replace('a1', 'a2'), block)).toBe(block.replace('a1', 'a2'))
    expect(restoreExitEcho(`${blockSent}\nadded`, block)).toBe(`${block}\nadded`)
    // A line removed there is removed here; a hidden line moved there is found by its mask.
    expect(restoreExitEcho('Setup steps\ndone', NOTE)).toBe('Setup steps\ndone')
    expect(restoreExitEcho('wifi password: •••\nSetup steps\ndone', NOTE)).toBe(`wifi password: ${PASSWORD}\nSetup steps\ndone`)
  })

  it('a hidden line sent twice for different words, whose count the service changed, keeps the local text whole', () => {
    const twins = `password: ${PASSWORD}\npassword: ${PASSWORD}x`
    const sent = exitMaskedText(twins)
    // The service removed one of the two: which one cannot be told, so neither is dropped here.
    expect(restoreExitEcho('password: •••', twins)).toBeNull()
    expect(restoreExitEcho(`${sent}\npassword: •••`, twins)).toBeNull()
    // The same words twice: whichever one was removed, the text is the same.
    const same = `password: ${PASSWORD}\npassword: ${PASSWORD}`
    expect(restoreExitEcho('password: •••', same)).toBe(`password: ${PASSWORD}`)
  })

  it('a service that sends its lines back with CRLF ends sent the same lines', () => {
    const crlf = (t: string): string => t.replace(/\n/g, '\r\n')
    expect(restoreExitEcho(crlf(exitMaskedText(NOTE)), NOTE)).toBe(NOTE)
    expect(restoreExitEcho(crlf(exitMaskedText(NOTE)).replace('done', 'done there'), NOTE)).toBe(NOTE.replace('done', 'done there'))
  })

  it('a line a key block holds and the same line outside it are never paired across the block', () => {
    const begin = ['-----BEGIN', 'RSA PRIVATE KEY-----'].join(' ')
    const end = ['-----END', 'RSA PRIVATE KEY-----'].join(' ')
    const local = ['S', begin, 'B', end, 'B', `password: ${PASSWORD}`, 'T'].join('\n')
    const sent = exitMaskedText(local)
    expect(sent).toBe('S\n•••\nB\npassword: •••\nT')
    // The service removed the B outside the block: the block keeps its own B.
    expect(restoreExitEcho('S\n•••\npassword: •••\nT', local)).toBe(['S', begin, 'B', end, `password: ${PASSWORD}`, 'T'].join('\n'))
    // The service removed the block: its lines go, the B outside stays.
    expect(restoreExitEcho('S\nB\npassword: •••\nT', local)).toBe(['S', 'B', `password: ${PASSWORD}`, 'T'].join('\n'))
  })

  it('a hidden line changed on the service, or a block broken there, keeps the local text whole and tells the user', async () => {
    const { log } = await import('../../../src/logging/index.js')
    const { reportExitConflict } = await import('../../../src/core/private-tasks/sync-exit-mask.js')
    const local = task()
    expect(restoreExitEcho('Setup steps\nwifi password for the lab: •••\ndone', NOTE)).toBeNull()
    const begin = ['-----BEGIN', 'RSA PRIVATE KEY-----'].join(' ')
    const block = `a1\n${begin}\nMIIEpAIBAAKCAQEAx9Zt\n${['-----END', 'RSA PRIVATE KEY-----'].join(' ')}\nb`
    expect(restoreExitEcho(exitMaskedText(block).replace('•••', '••• and more'), block)).toBeNull()
    const conflicts: string[] = []
    const kept = keepLocalText({ note: 'Setup steps\nwifi password for the lab: •••' }, local, { ...echoes, onConflict: (f) => conflicts.push(f) })
    expect(kept).not.toHaveProperty('note')
    expect(conflicts).toEqual(['note'])
    const error = vi.spyOn(log.task, 'error').mockImplementation(() => {})
    reportExitConflict(SVC, 't-exit', 'note')
    reportExitConflict(SVC, 't-exit', 'note')
    expect(error).toHaveBeenCalledTimes(1)
    expect(String(error.mock.calls[0][0])).toContain('t-exit')
    error.mockRestore()
  })

  it('while the exit masks nothing, a pull is left as it came', () => {
    expect(keepLocalText({ note: 'Setup steps\nwifi password: •••\ndone' }, task()).note).toBe('Setup steps\nwifi password: •••\ndone')
  })

  it('a text with no mask, or no local text, is left as it came', () => {
    expect(restoreExitEcho('plain words', NOTE)).toBe('plain words')
    expect(restoreExitEcho('password: •••', undefined)).toBe('password: •••')
  })
})

/**
 * Every place where text a plugin sends becomes a task's note or summary, and what holds the echo back there.
 * A new pull context or plugin write path that writes a note fails the scan below until it is listed.
 */
const ECHO_PATHS: Array<[file: string, line: RegExp, why: string]> = [
  ['src/web/server.ts', /keepLocalText\(resolvePulledLinks\(updates, existingTask, linkIndex\), existingTask, \{\s*exitEchoes, onConflict: \(field\) => reportExitConflict\(plugin\.id, id, field\),/, 'a plugin pull (SyncPollContext.updateTask) merges echoed lines in keepLocalText, and tells a conflict'],
  ['src/core/sync-reconciler.ts', /delete \(updates as any\)\.note;\s*\n\s*delete \(updates as any\)\.summary;\s*\n\s*delete \(updates as any\)\.conversation_log;/, "the reconciler's pull never writes a note, a summary or a log"],
  ['src/core/plugins/plugin-walnut-writes.ts', /const note = restoreExitEcho\(patch\.note, local\)\n\s*if \(note === null\)/, "a plugin's own write of a note traces echoed lines, or leaves the note whole"],
]

/** Where a plugin reads a task's note outside its sync's arguments, and what shows it the masked view there. */
const VIEW_PATHS: Array<[file: string, line: RegExp]> = [
  ['src/web/server.ts', /getTasks: \(\) => localTasks\.map\(shown\)/],
  ['src/web/server.ts', /return shown\(updatedTask\)/],
  ['src/core/plugins/plugin-task-shapes.ts', /return publicTask\(await exitMasksFor\(pluginId\) \? exitMaskedTask\(task\) : task\)/],
  // What a pull approves as outside already is the copy the service holds.
  ['src/web/server.ts', /pulledText\[f\] = exitMasks && \(EXIT_MASKED_FIELDS as readonly string\[\]\)\.includes\(f\) \? exitMaskedText\(text\) : text/],
]

describe('every way a plugin writes a note back holds the echo', () => {
  it.each(ECHO_PATHS)('%s holds its line', (file, line) => {
    expect(line.test(fs.readFileSync(path.join(ROOT, file), 'utf8')), `${file} must keep ${line}`).toBe(true)
  })

  it.each(VIEW_PATHS)('%s shows a plugin the masked view', (file, line) => {
    expect(line.test(fs.readFileSync(path.join(ROOT, file), 'utf8')), `${file} must keep ${line}`).toBe(true)
  })

  it("every task the plugin API answers with goes through the exit view, never publicTask itself", () => {
    const files = (function walk(dir: string): string[] {
      return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
        const p = path.join(dir, e.name)
        return e.isDirectory() ? walk(p) : /\.tsx?$/.test(e.name) ? [p] : []
      })
    })(path.join(ROOT, 'src'))
    const calls = files.flatMap((f) => {
      const rel = path.relative(ROOT, f).split(path.sep).join('/')
      return [...fs.readFileSync(f, 'utf8').matchAll(/\bpublicTask\(/g)].map(() => rel)
    })
    // The definition and the one call inside pluginTaskView.
    expect(calls).toEqual(['src/core/plugins/plugin-task-shapes.ts', 'src/core/plugins/plugin-task-shapes.ts'])
  })

  it("a plugin whose service others read gets the masked note back from the plugin API", async () => {
    const { pluginTaskView } = await import('../../../src/core/plugins/plugin-task-shapes.js')
    setConfig({ experiment: true, check: true })
    expect((await pluginTaskView(SVC, task())).note).toBe('Setup steps\nwifi password: •••\ndone')
    setConfig({ experiment: true, check: false })
    expect((await pluginTaskView(SVC, task())).note).toBe(NOTE)
  })

  it('a new pull context or plugin note write is listed', () => {
    const files = (function walk(dir: string): string[] {
      return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
        const p = path.join(dir, e.name)
        return e.isDirectory() ? walk(p) : /\.tsx?$/.test(e.name) ? [p] : []
      })
    })(path.join(ROOT, 'src'))
    const listed = new Set(ECHO_PATHS.map(([f]) => f))
    const writers = files.map((f) => ({ rel: path.relative(ROOT, f).split(path.sep).join('/'), text: fs.readFileSync(f, 'utf8') }))
      // A pull context built for a plugin, or a plugin's write that sets a task's note.
      .filter(({ text }) => /:\s*SyncPollContext\s*=\s*\{/.test(text) || /typeof patch\.note === 'string'/.test(text))
      .map(({ rel }) => rel)
    expect(writers.filter((r) => !listed.has(r)), 'list the path in ECHO_PATHS with what holds the echo back').toEqual([])
  })
})

// 2026-12-08: with the experiment on, every 30 s sync poll ran the rule's regexes over every task's note, summary
// and log (1.4 s of loop each time on a real install). The rule is fixed for the process, so a text runs it once.
describe('the exit mask runs the rule once per text, and a poll never holds the loop on it', () => {
  it('a second poll over the same tasks runs the rule no more', async () => {
    const tasks = Array.from({ length: 50 }, (_, i) => ({ id: `t${i}`, note: `${NOTE}\nrow ${i}`, summary: `${SUMMARY} ${i}`, conversation_log: `${LOG} ${i}` }))
    const breathe = async (): Promise<void> => {}
    await buildExitViews(tasks, breathe)
    const after = exitRuleRuns()
    // A later poll reads the store again: new objects, the same words.
    const views = await buildExitViews(tasks.map((t) => ({ ...t })), breathe)
    expect(exitRuleRuns()).toBe(after)
    const t0 = tasks[0]
    expect(views).toBeInstanceOf(WeakMap)
    expect(exitMaskedTask(t0).note).not.toContain(PASSWORD)
    expect(exitRuleRuns()).toBe(after)
  })

  it('a changed text runs the rule for itself only', () => {
    const before = exitRuleRuns()
    exitMaskedText(`${NOTE}\nfresh line ${Date.now()}`)
    expect(exitRuleRuns()).toBe(before + 1)
  })

  it('the views of a poll are built giving the loop back between tasks', async () => {
    const tasks = Array.from({ length: 5 }, (_, i) => ({ id: `b${i}`, note: `${NOTE} ${i}` }))
    let breaths = 0
    const views = await buildExitViews(tasks, async () => { breaths++ })
    expect(breaths).toBe(tasks.length)
    for (const t of tasks) expect(views.get(t)?.note).not.toContain(PASSWORD)
  })

  it('the sync poll builds its masked views before getTasks, never inside it', () => {
    const src = fs.readFileSync(path.join(ROOT, 'src/web/server.ts'), 'utf8')
    const built = src.indexOf('await buildExitViews(localTasks, breathe, viewOf)')
    expect(built).toBeGreaterThan(-1)
    // The masks off, the rows still go without what stays in Walnut.
    expect(src).toContain('const viewOf = exitMasks ? exitMaskedTask : syncTaskView')
    expect(built).toBeLessThan(src.indexOf('getTasks: () => localTasks.map(shown)'))
  })
})

// Each start ran the rule over every task's texts again, about 2 s of the loop, though nearly every text was judged
// before the restart. What is kept over it is which texts are clean, for the rule that said so.
describe('a restart runs the rule only over the texts not known to be clean', () => {
  const KEPT = path.join(WALNUT_HOME, 'cache', 'sync-exit-clean.json')
  const tasks = Array.from({ length: 300 }, (_, i) => ({ id: `r${i}`, note: `Plain words about shelf ${i}`, summary: i < 3 ? `${SUMMARY} ${i}` : '' }))
  /** The module as a new process has it: nothing in memory, the file on disk. */
  const started = async (): Promise<typeof import('../../../src/core/private-tasks/sync-exit-mask.js')> => {
    vi.resetModules()
    return await import('../../../src/core/private-tasks/sync-exit-mask.js')
  }
  const breathe = async (): Promise<void> => {}
  beforeEach(() => fs.rmSync(KEPT, { force: true }))

  it('the next start runs it over the texts that hold a credential, and masks them again', async () => {
    const first = await started()
    await first.buildExitViews(tasks, breathe)
    await first.exitCleanSettled()
    expect(first.exitRuleRuns()).toBe(303)
    const next = await started()
    const again = tasks.map((t) => ({ ...t }))
    // Two plugins may poll at once: both wait for the one list.
    const [views, others] = await Promise.all([next.buildExitViews(again, breathe), next.buildExitViews(again, breathe)])
    expect(next.exitRuleRuns()).toBe(3)
    for (const t of again.slice(0, 3)) for (const v of [views, others]) expect(v.get(t)?.summary).not.toContain(CODE)
    expect(views.get(again[5])?.note).toBe(tasks[5].note)
    expect(next.exitMaskedText(`${NOTE} new`)).not.toContain(PASSWORD)
  })

  it('the file holds no text, no credential and no key of a text that has one', async () => {
    const first = await started()
    await first.buildExitViews(tasks, breathe)
    await first.exitCleanSettled()
    const raw = fs.readFileSync(KEPT, 'utf8')
    expect(raw).not.toContain(CODE)
    expect(raw).not.toContain('shelf')
    expect((JSON.parse(raw) as { clean: string }).clean.split(' ')).toHaveLength(300)
  })

  it('another rule, or a file that is broken, starts from nothing', async () => {
    const first = await started()
    await first.buildExitViews(tasks, breathe)
    await first.exitCleanSettled()
    const kept = JSON.parse(fs.readFileSync(KEPT, 'utf8')) as { rule: string; clean: string }
    for (const text of [JSON.stringify({ ...kept, rule: `${kept.rule} older` }), '{"rule":', '[]', 'null']) {
      fs.writeFileSync(KEPT, text)
      const next = await started()
      await next.buildExitViews(tasks, breathe)
      await next.exitCleanSettled()
      expect(next.exitRuleRuns()).toBe(303)
    }
  })

  it('a list that cannot be written costs the poll nothing', async () => {
    fs.rmSync(path.dirname(KEPT), { recursive: true, force: true })
    fs.writeFileSync(path.dirname(KEPT), 'in the way')
    try {
      const first = await started()
      const views = await first.buildExitViews(tasks, breathe)
      expect(views.get(tasks[0])?.summary).not.toContain(CODE)
      await first.exitCleanSettled()
    } finally {
      fs.rmSync(path.dirname(KEPT), { force: true })
    }
  })

  it('whatever decides what the exit masks is in what the list holds for', () => {
    const src = fs.readFileSync(path.join(ROOT, 'src/core/credential-text.ts'), 'utf8')
    const from = (name: string): string => { const at = src.indexOf(`export function ${name}(`); return src.slice(at, src.indexOf('\n}\n', at)) }
    const identity = from('credentialRuleFingerprint') + from('credentialRuleIdentity')
    const names = [...src.matchAll(/^(?:export )?(?:default )?(?:async )?(?:const|let|var|function|class)[ *]+([\w$]+)/gm)].map((m) => m[1])
    expect(names.length).toBeGreaterThan(45)
    const NOT_THE_RULE = new Set([
      // Parts of the patterns that are listed.
      'SECRET_WORDS_LATIN', 'SECRET_WORDS_CJK', 'CODE_WORDS', 'SHORT_WORDS', 'LATIN', 'GLUE', 'HARD_GLUE', 'RUN', 'NOT_SECRET_CODE',
      // What a hidden value is shown as, and who hears of it: a text left alone has none.
      'CREDENTIAL_MASK', 'CREDENTIAL_STAND_IN', 'maskObserver', 'setMaskObserver',
      // Other readers of the rule, which the exit never calls.
      'credentialValuesIn', 'maskValuesIn', 'nothingLeft',
      'credentialRuleFingerprint', 'credentialRuleIdentity',
    ])
    expect(names.filter((name) => !NOT_THE_RULE.has(name) && !new RegExp(`\\b${name}\\b`).test(identity)), 'name it in credentialRuleIdentity').toEqual([])

    // The exit's own step: one function, whose text the list holds for, and no call of the rule beside it.
    expect(cleanHeldFor('a step')).not.toBe(cleanHeldFor('a step more'))
    const exit = fs.readFileSync(path.join(ROOT, 'src/core/private-tasks/sync-exit-mask.ts'), 'utf8')
    const at = exit.indexOf('function exitRule(')
    const outside = exit.slice(0, at) + exit.slice(exit.indexOf('\n}\n', at))
    expect(outside.match(/isBareCredentialLine\(|maskCredentials\w*\(/g)).toBeNull()
    expect(outside).toContain('const masked = exitRule(text);')
    expect(outside.match(/CleanKeys\(String\(exitRule\)/g)).toHaveLength(2)
  })
})

describe('what stays in Walnut (sync-task-fields.ts)', () => {
  // The words on a task's status can quote a card of another task, one kept local too.
  const OTHER = 'Which seeds for the hidden bed?'
  const row = (): Task => ({
    ...task(), ext: {}, ...Object.fromEntries(HERE_ONLY_FIELDS.map((k) => [k, { text: OTHER }])),
    user_status: { state: 'needs', ask: OTHER, asks: [{ text: OTHER }] },
  }) as unknown as Task

  it.each([[true, true], [true, false], [false, true]])('goes to no plugin with any method (masks %s, check %s), and the row keeps it', async (experiment, check) => {
    setConfig({ experiment, check })
    const got: string[] = []
    const raw = new Proxy({}, {
      get: (_t, prop) => (typeof prop === 'symbol' ? undefined : async (...args: unknown[]) => {
        got.push(JSON.stringify(args))
        ;(args[0] as Task).ext = { remote: 'r-1' }
        return null
      }),
    }) as IntegrationSync
    const guarded = guardSync(SVC, raw) as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>
    for (const m of TASK_ARG_METHODS) {
      const one = row()
      const before = structuredClone(one)
      await guarded[m]!(one, row())
      expect(one, m).toEqual({ ...before, ext: { remote: 'r-1' } })
    }
    await guarded.deleteProjectRemote!({ project: 'Garden', tasks: [row()] })
    expect(got).toHaveLength(TASK_ARG_METHODS.size + 1)
    for (const sent of got) {
      expect(sent).toContain('Set up the room')
      expect(sent).not.toContain('hidden bed')
    }
  })

  it('is left out of what a poll shows a service others read', () => {
    expect(JSON.stringify(exitMaskedTask(row()))).not.toContain('hidden bed')
    const plain = { id: 't-plain', source: SVC, title: 'Sand the door' } as Task
    expect(exitMaskedTask(plain)).toBe(plain)
  })
})
