/**
 * A vitest reporter that keeps every error a test file failed with outside its tests, which the
 * JSON reporter drops: its `message` is the first error vitest put on the FILE alone, so a
 * beforeAll or afterAll inside a describe (its errors sit on that suite), an error with a stack and
 * no message, a second error, and an uncaught error or rejection a file's code threw (vitest keeps
 * those apart from every file) all left a failed file with an empty message (2026-12-18: CI's e2e
 * gate printed `copyless-away-restart-e2e.test.ts :: <file failed outside its tests>` and nothing
 * else, twice).
 *
 * Output at $WALNUT_FILE_ERRORS_OUT: { files: { "<file path>": ["<where>\n<stack>", ...] },
 * unhandled: [{ file: "<file path>" | null, text: "<type>\n<stack>" }, ...] }. An uncaught error
 * is in both: under the file vitest names in it, and in `unhandled`, as it fails no file by itself.
 *
 * `diffs`: { "<file path>": { "<full test name>": "<expected and received, line by line>" } }, for
 * each failed test whose matcher compared two values. The JSON report keeps the message alone, which
 * for an object names no field ("expected { ok: true, …(20) } to match object { ok: true, …(6) }",
 * 2026-12-27: one field of eight differed, and the log could not say which).
 */
import fs from 'node:fs'
import { stripVTControlCharacters } from 'node:util'
import { LongFileNotes } from './long-file-notes.mjs'

/**
 * One error as text: its name and message, then its stack's frames, its cause after. Not the stack
 * alone: vitest's hook and test timeouts copy the stack of an error whose message was
 * "STACK_TRACE_ERROR", so the stack's first line is that placeholder and only `message` holds
 * "Hook timed out in 120000ms".
 */
export function errorText(error) {
  if (error == null) return ''
  if (typeof error !== 'object') return String(error)
  const message = typeof error.message === 'string' ? error.message : ''
  const title = [typeof error.name === 'string' ? error.name : 'Error', message].filter(Boolean).join(': ')
  const stack = typeof error.stack === 'string' ? error.stack.trim() : ''
  const frames = stack.split('\n').filter((l) => /^\s*at\s/.test(l)).join('\n')
  const head = stack && (!message || stack.includes(message))
    ? stack
    : [title || JSON.stringify(error), frames].filter(Boolean).join('\n')
  const cause = error.cause ? `\nCaused by: ${errorText(error.cause)}` : ''
  return `${head}${cause}`
}

/** Every error of `file` that is not a test's own, each led by where it was raised. */
export function fileErrors(file) {
  const out = []
  for (const e of file.result?.errors ?? []) out.push(`in the file (a top-level hook, a setup file, or its import)\n${errorText(e)}`)
  const walk = (suite) => {
    for (const t of suite.tasks ?? []) {
      if (t.type !== 'suite') continue
      for (const e of t.result?.errors ?? []) out.push(`in a beforeAll or afterAll of describe "${t.name}"\n${errorText(e)}`)
      walk(t)
    }
  }
  walk(file)
  return out
}

/** The diff of each failed test of `file` that has one, by the full name the JSON report gives it. */
export function testDiffs(file) {
  const out = {}
  const walk = (suite, names) => {
    for (const t of suite.tasks ?? []) {
      const full = [...names, t.name]
      if (t.type === 'suite') { walk(t, full); continue }
      // The last try's: the one that failed the test.
      const diff = t.result?.state === 'fail' ? (t.result.errors ?? []).map((e) => e?.diff).filter((d) => typeof d === 'string' && d.trim()).at(-1) : null
      if (diff) out[full.join(' ')] = stripVTControlCharacters(diff).trim()
    }
  }
  walk(file, [])
  return out
}

/** The report for `files` and the run's unhandled `errors`: each unhandled error under the file vitest names in it. */
export function collect(files = [], errors = []) {
  const byFile = {}
  const diffs = {}
  for (const f of files) {
    const own = fileErrors(f)
    if (own.length) byFile[f.filepath] = own
    const compared = testDiffs(f)
    if (Object.keys(compared).length) diffs[f.filepath] = compared
  }
  const unhandled = []
  for (const e of errors) {
    const where = e?.VITEST_TEST_PATH
    const during = e?.VITEST_TEST_NAME ? ` during test "${e.VITEST_TEST_NAME}"` : e?.VITEST_AFTER_ENV_TEARDOWN ? ' after the file ended' : ''
    const text = `${e?.type ?? 'Unhandled error'}${during}\n${errorText(e)}`
    if (where) (byFile[where] ??= []).push(text)
    unhandled.push({ file: where ?? null, text })
  }
  return { files: byFile, unhandled, diffs }
}

export default class FileErrorsReporter {
  notes = new LongFileNotes()

  onInit(vitest) { this.vitest = vitest }
  onTestModuleStart(module) { this.notes.started(module.moduleId) }
  onTestModuleEnd(module) { this.notes.ended(module.moduleId) }
  onTestCaseReady(test) { this.notes.test(test.module.moduleId, test.fullName) }
  onTaskUpdate(packs) {
    for (const [id, result] of packs) {
      const error = result?.errors?.at(-1)
      const task = error && this.vitest?.state.idMap.get(id)
      if (task?.file) this.notes.failedTry(task.file.filepath, task.name, String(error.message ?? error))
    }
  }

  onFinished(files = [], errors = []) {
    const out = process.env.WALNUT_FILE_ERRORS_OUT
    if (!out) return
    fs.writeFileSync(out, JSON.stringify(collect(files, errors)))
  }
}
