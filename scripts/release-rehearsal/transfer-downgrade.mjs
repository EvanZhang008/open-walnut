#!/usr/bin/env bun
/**
 * The new-task Transfer's upgrade and downgrade, rehearsed against a REAL older release from the
 * registry: do the tasks an older release's Transfer created still open on this tree, and again
 * after going back to that release?
 *
 *   bun scripts/release-rehearsal/transfer-downgrade.mjs [--older <version>|latest] [--out <dir>]
 *
 * Up to 0.6.50 a Transfer (POST /api/v1/tasks/:id/transfer, core/transfer/transfer.ts transferTask)
 * made a NEW task beside the source: the new task got `transferred_from`, its own session started
 * with the conversation replayed (or a native fork, `transfer_state: 'pending'` until confirmed, a
 * `transfer: { id, error? }` when it was not), and the source got `transferred_to` and was completed.
 * This tree runs every transfer inside the task (core/transfer/in-task.ts) and reads an older
 * version's pending task as an unconfirmed transfer (core/transfer/transfer-jobs.ts).
 *
 *   old    the older release, installed from npm, serves a home of its own (mock `claude`). It makes
 *          tasks A, B and C, each with a session that answered, then runs its own Transfer: A to
 *          another folder (the replay path), B to another model in place (the native fork path, to
 *          its confirm), C the same as B but stopped mid-fork: the rehearsal's `claude` shim holds the
 *          fork's CLI start, and the server is stopped while the new task reads `transfer_state:
 *          'pending'` (transfer.ts:528-534, the state a restart mid-fork leaves). Each one is judged
 *          against what 0.6.50's transferTask writes on that path.
 *   main   this tree serves the same home. Judged: every task opens, its session list holds its
 *          session, every history reads, the lists show them, the moved markers name tasks that
 *          open, C's pending transfer reads as unconfirmed and nothing completes it, no 5xx; then an
 *          in-task transfer of A's new task to a third folder works.
 *   back   the rollback check lets the older release back, and it serves the home this tree wrote.
 *          Judged: the same reads, and the task this tree transferred in place opens on its new session.
 *
 * Evidence: <out>/transfer-downgrade.json.
 */
import { execFileSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import Database from '../../src/lib/sqlite.ts'
import { IsolatedWalnut, MOCK_CLAUDE } from './walnut.mjs'
import { installOlder, olderManifest } from './mixed-leader-host.mjs'

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const nonce = () => crypto.randomBytes(4).toString('hex')
const ask = (label, mark) => ({ text: `snapshot-clean-turn:answered ${label} ${mark}`, answer: `answered ${label} ${mark}` })
const ENV = { WALNUT_NO_AUTO_UPDATE: '1' }
const HOME_NAME = 'home'
const FIELDS = ['id', 'title', 'phase', 'cwd', 'session_id', 'transferred_from', 'transferred_to', 'transfer_state', 'transfer']
const pick = (t) => (t ? Object.fromEntries(FIELDS.filter((k) => t[k] !== undefined).map((k) => [k, t[k]])) : null)

// ── Driving one server ─────────────────────────────────────────────────────────

/** A walnut on the shared home, its every call recorded (status per path) for the no-5xx check. */
function walnutOn(work, bin, phase, report) {
  const w = new IsolatedWalnut({ work, name: HOME_NAME, bin, extraEnv: ENV })
  // The mock CLI, except a fork's start (`--resume <id> --fork-session`) while HOLD exists: that one
  // marks HELD and waits, and once HOLD goes it exits without running (the start a restart lost).
  const [hold, held] = [path.join(w.dir, 'HOLD'), path.join(w.dir, 'HELD')]
  const beBun = process.env.BUN_BE_BUN ? 'BUN_BE_BUN=1 ' : ''
  const shim = `#!/bin/sh\ncase " $* " in *" --fork-session "*) if [ -e '${hold}' ]; then : > '${held}'; while [ -e '${hold}' ]; do sleep 1; done; exit 1; fi;; esac\n${beBun}exec "${process.execPath}" "${MOCK_CLAUDE}" "$@"\n`
  for (const p of [path.join(w.binDir, 'claude'), path.join(w.home, '.local/bin/claude')]) fs.writeFileSync(p, shim, { mode: 0o755 })
  Object.assign(w, { hold, held })
  const raw = w.api.bind(w)
  w.api = async (method, p, body) => {
    const r = await raw(method, p, body).catch((err) => ({ status: 0, json: null, text: String(err) }))
    report.calls.push({ phase, method, path: p, status: r.status, ...(r.status >= 500 || r.status === 0 ? { body: r.text.slice(0, 400) } : {}) })
    return r
  }
  return w
}

async function history(w, sid) {
  const { status, json } = await w.api('GET', `/api/v1/sessions/${sid}/history?tail=200`)
  const messages = Array.isArray(json?.messages) ? json.messages : []
  return { status, messages, assistant: messages.filter((m) => m.role === 'assistant' && typeof m.text === 'string').map((m) => m.text) }
}

/** Wait until the session's history holds an assistant message that `match` accepts. */
async function waitAssistant(w, sid, match, timeoutMs = 180_000) {
  let h = null
  for (const deadline = Date.now() + timeoutMs; Date.now() < deadline; await sleep(2_000)) {
    h = await history(w, sid)
    const hit = h.assistant.find(match)
    if (hit) return hit
  }
  throw new Error(`session ${sid} gave no matching answer (history ${h?.status}, ${h?.assistant.length ?? 0} answers: ${JSON.stringify(h?.assistant.slice(-2))})`)
}

async function taskWithSession(w, label, cwd) {
  const title = `Transfer rehearsal ${label} ${nonce()}`
  const made = await w.api('POST', '/api/v1/tasks', { title })
  const taskId = made.json?.task?.id
  if (made.status !== 201 || !taskId) throw new Error(`POST /api/v1/tasks answered ${made.status} ${made.text.slice(0, 300)}`)
  const one = ask(label, nonce())
  const res = await w.api('POST', '/api/v1/sessions', { cwd, message: one.text, taskId })
  const sessionId = res.json?.sessionId
  if (res.status !== 201 || !sessionId) throw new Error(`POST /api/v1/sessions answered ${res.status} ${res.text.slice(0, 300)}`)
  await waitAssistant(w, sessionId, (t) => t.includes(one.answer))
  return { taskId, title, sessionId, answer: one.answer }
}

/** POST a transfer and follow its job to the end (POST and GET each wait at most 25 s). */
async function transfer(w, taskId, body) {
  let r = await w.api('POST', `/api/v1/tasks/${taskId}/transfer`, { ...body, wait_ms: 25_000 })
  const post = { status: r.status, json: r.json ?? r.text.slice(0, 400) }
  for (let i = 0; r.status === 202 && r.json?.transferId && i < 12; i++) r = await w.api('GET', `/api/v1/transfers/${r.json.transferId}?wait_ms=25000`)
  return { post, final: { status: r.status, json: r.json ?? r.text.slice(0, 400) } }
}

async function rawTask(w, id) {
  const r = await w.api('GET', `/api/tasks/${id}`)
  return r.status === 200 ? (r.json?.task ?? r.json) : null
}

async function allTasks(w) {
  const r = await w.api('GET', '/api/tasks')
  return Array.isArray(r.json) ? r.json : Array.isArray(r.json?.tasks) ? r.json.tasks : []
}

// ── The judge, the same for every server after the old one wrote ─────────────────

async function judge(w, phase, rec, check) {
  const ids = Object.values(rec.tasks).map((t) => t.id)
  const v1List = await w.api('GET', '/api/v1/tasks')
  const v1Ids = new Set((v1List.json?.tasks ?? []).map((t) => t.id))
  const webIds = new Set((await allTasks(w)).map((t) => t.id))
  for (const [key, t] of Object.entries(rec.tasks)) {
    const v1 = await w.api('GET', `/api/v1/tasks/${t.id}`)
    check(phase, `${key} opens (v1)`, v1.status === 200 && v1.json?.task?.title === t.title, { status: v1.status, title: v1.json?.task?.title ?? v1.text.slice(0, 200) })
    const raw = await rawTask(w, t.id)
    check(phase, `${key} opens (web)`, !!raw && raw.title === t.title, pick(raw))
    if (t.sid) {
      const sessions = await w.api('GET', `/api/sessions/task/${t.id}`)
      const listed = (sessions.json?.sessions ?? []).map((x) => x.claudeSessionId)
      check(phase, `${key} sessions list holds its session`, sessions.status === 200 && listed.includes(t.sid), { status: sessions.status, want: t.sid, listed })
    }
    check(phase, `${key} in both task lists`, v1Ids.has(t.id) && webIds.has(t.id), { v1: v1Ids.has(t.id), web: webIds.has(t.id), v1Status: v1List.status })
    rec.read ??= {}
    rec.read[`${phase}:${key}`] = pick(raw)
  }
  for (const [key, s] of Object.entries(rec.sessions)) {
    const h = await history(w, s.sid)
    check(phase, `session ${key} history reads`, h.status === 200 && h.assistant.some((a) => a.includes(s.answer)), { status: h.status, messages: h.messages.length, want: s.answer.slice(0, 120) })
  }
  // The moved markers: each names a task that opens, and the pair points at each other.
  for (const [from, to] of rec.pairs) {
    const src = await rawTask(w, rec.tasks[from].id)
    const dst = await rawTask(w, rec.tasks[to].id)
    const ok = src?.transferred_to === rec.tasks[to].id && dst?.transferred_from === rec.tasks[from].id
    check(phase, `${from} -> ${to} markers point at tasks that open`, ok, { source: pick(src), target: pick(dst) })
  }
  // A transfer stopped mid-fork: unconfirmed, and nothing completed, linked or removed it on its own.
  for (const p of rec.pending) {
    const r = await w.api('GET', `/api/v1/transfers/${p.transferId}`)
    check(phase, `${p.to}'s pending transfer reads as unconfirmed`,
      r.status === 200 && r.json?.state === 'unconfirmed' && r.json?.taskId === rec.tasks[p.to].id && r.json?.sourceTaskId === rec.tasks[p.from].id, { status: r.status, json: r.json ?? r.text.slice(0, 300) })
    const src = await rawTask(w, rec.tasks[p.from].id)
    const dst = await rawTask(w, rec.tasks[p.to].id)
    check(phase, `${p.from} -> ${p.to} still as the older release left it`,
      dst?.transferred_from === rec.tasks[p.from].id && dst?.transfer_state === 'pending' && dst?.transfer?.id === p.transferId && dst?.phase === p.toPhase
        && src?.phase === p.fromPhase && src?.transferred_to === undefined, { source: pick(src), target: pick(dst), want: p })
  }
  const health = await w.api('GET', '/api/system/health')
  check(phase, 'server still healthy', health.status === 200 && w.server?.exitCode === null, { status: health.status })
}

/** The tasks as 0.6.50's store holds them (core/task-db.ts: columns, the rest in `payload`), read only. */
function readStoreTasks(file, tasks) {
  const db = new Database(file, { readonly: true, fileMustExist: true })
  try {
    const out = {}
    for (const [key, t] of Object.entries(tasks)) {
      const row = db.prepare('SELECT * FROM tasks WHERE id = ?').get(t.id)
      if (!row) { out[key] = null; continue }
      const { payload, ...cols } = row
      const extra = payload ? JSON.parse(payload) : {}
      out[key] = pick({ ...extra, ...Object.fromEntries(Object.entries(cols).filter(([, v]) => v !== null)) })
    }
    return out
  } finally { db.close() }
}

async function rollbackCheck(older, home) {
  const { checkRollbackData } = await import(path.join(repo, 'scripts/lib/rollback-data-check.mjs'))
  try { return { passes: true, result: await checkRollbackData({ file: older.file, home }) } } catch (err) { return { passes: false, refusal: err.message } }
}

async function main() {
  const argv = process.argv.slice(2)
  const arg = (k, d) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : d }
  const out = path.resolve(arg('--out', fs.mkdtempSync(path.join(os.tmpdir(), 'transfer-downgrade.'))))
  fs.rmSync(path.join(out, 'work', HOME_NAME), { recursive: true, force: true })
  const work = path.join(out, 'work')
  fs.mkdirSync(work, { recursive: true })
  const older = await installOlder(work, await olderManifest(arg('--older', '0.6.50')))
  // The version alone can equal the older one (no bump yet): the commit names this tree.
  const head = (() => { try { return execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim() } catch { return 'unknown' } })()
  const thisVersion = `${JSON.parse(fs.readFileSync(path.join(repo, 'package.json'), 'utf8')).version} (source ${head})`
  const report = { at: new Date().toISOString(), older: older.version, olderPrinted: older.printed, thisTree: thisVersion, phases: {}, checks: [], calls: [] }
  const check = (phase, name, ok, evidence) => {
    report.checks.push({ phase, name, ok: !!ok, evidence })
    process.stdout.write(`  ${ok ? 'ok' : 'FAIL'} [${phase}] ${name}${ok ? '' : ` ${JSON.stringify(evidence).slice(0, 600)}`}\n`)
  }
  const noServerErrors = (phase) => {
    const bad = report.calls.filter((c) => c.phase === phase && (c.status >= 500 || c.status === 0))
    check(phase, 'no 5xx or failed call', bad.length === 0, bad.slice(0, 10))
  }
  const mainBin = path.join(work, 'main-leader')
  fs.writeFileSync(mainBin, `#!/bin/sh\nexec '${process.execPath}' '${path.join(repo, 'src/cli.ts')}' "$@"\n`, { mode: 0o755 })
  const rec = { tasks: {}, sessions: {}, pairs: [], pending: [] }
  const finish = (err) => {
    if (err) check('run', 'scenario ran to the end', false, { error: err instanceof Error ? err.stack : String(err) })
    report.ok = report.checks.every((c) => c.ok)
    report.record = rec
    fs.writeFileSync(path.join(out, 'transfer-downgrade.json'), JSON.stringify(report, null, 2))
    const failed = report.checks.filter((c) => !c.ok)
    process.stdout.write(`\n${older.version} -> ${thisVersion} -> ${older.version}: ${report.checks.length - failed.length}/${report.checks.length} checks pass\n`)
    for (const c of failed) process.stdout.write(`  FAIL [${c.phase}] ${c.name}\n`)
    process.stdout.write(`evidence: ${path.join(out, 'transfer-downgrade.json')} (servers: ${path.join(work, HOME_NAME)})\n`)
    process.exit(report.ok ? 0 : 1)
  }

  try {
    // ── old: the older release's own Transfer makes the new tasks ──
    const folders = ['a', 'b', 'c'].map((f) => path.join(work, HOME_NAME, `folder-${f}`))
    for (const f of folders) fs.mkdirSync(f, { recursive: true })
    let w = walnutOn(work, older.launcher, 'old', report)
    const old = report.phases.old = {}
    try {
      await w.start()
      old.status = (await w.api('GET', '/api/v1/status')).json?.version
      check('old', `the older release serves (${old.status})`, old.status === older.version, { version: old.status })
      // A: another folder on the same host, the replay path (planner.ts: not in place, so no native fork).
      const a = await taskWithSession(w, 'A', folders[0])
      rec.tasks.A = { id: a.taskId, title: a.title, sid: a.sessionId }
      rec.sessions.A = { sid: a.sessionId, answer: a.answer }
      old.transferA = await transfer(w, a.taskId, { cwd: folders[1] })
      const ja = old.transferA.final.json ?? {}
      const newA = ja.taskId ? await rawTask(w, ja.taskId) : null
      const srcA = await rawTask(w, a.taskId)
      check('old', 'the older Transfer of A made a new task (replay): source completed and linked, new task linked with its session',
        old.transferA.final.status === 200 && ja.history === 'replay' && !!newA && newA.id !== a.taskId && newA.transferred_from === a.taskId
          && !!newA.session_id && newA.session_id === ja.sessionId && srcA?.phase === 'COMPLETE' && srcA?.transferred_to === newA.id,
        { response: old.transferA, newA: pick(newA), source: pick(srcA) })
      if (!newA) throw new Error('the older Transfer of A made no task: nothing to rehearse')
      rec.tasks.newA = { id: newA.id, title: newA.title, sid: newA.session_id }
      rec.pairs.push(['A', 'newA'])
      if (newA.session_id) rec.sessions.newA = { sid: newA.session_id, answer: (await waitAssistant(w, newA.session_id, (t) => t.includes('processed your message'))).slice(0, 200) }

      // B: only the model, in place: 0.6.50's native fork, to its confirm (transfer.ts:403-405).
      const b = await taskWithSession(w, 'B', folders[0])
      rec.tasks.B = { id: b.taskId, title: b.title, sid: b.sessionId }
      rec.sessions.B = { sid: b.sessionId, answer: b.answer }
      // Words for the fork's first turn: its answer echoes them, which B's copied answers never hold.
      const forkTurn = `fork turn ${nonce()}`
      old.transferB = await transfer(w, b.taskId, { model: 'sonnet', message: forkTurn })
      const jb = old.transferB.final.json ?? {}
      const newB = jb.taskId ? await rawTask(w, jb.taskId) : (await allTasks(w)).find((t) => t.transferred_from === b.taskId) ?? null
      const srcB = await rawTask(w, b.taskId)
      check('old', 'the older Transfer of B took the native fork path to its confirm: transfer_state done, its transfer id kept, source completed and linked',
        old.transferB.final.status === 200 && jb.history === 'native-copy' && !!newB && newB.transferred_from === b.taskId && newB.transfer_state === 'done'
          && newB.transfer?.id === jb.transferId && !!newB.session_id && newB.session_id === jb.sessionId && srcB?.phase === 'COMPLETE' && srcB?.transferred_to === newB.id,
        { response: old.transferB, newB: pick(newB), source: pick(srcB) })
      if (newB) {
        rec.tasks.newB = { id: newB.id, title: newB.title, sid: newB.session_id }
        rec.pairs.push(['B', 'newB'])
        if (newB.session_id) {
          const said = await waitAssistant(w, newB.session_id, (t) => t.includes(forkTurn)).catch((err) => ({ error: err.message }))
          check('old', 'the fork of B ran a turn of its own', typeof said === 'string', said)
          rec.sessions.newB = { sid: newB.session_id, answer: forkTurn }
        }
      }

      // C: the same pick as B, its fork's CLI start held; the server stops while the new task is pending.
      const c = await taskWithSession(w, 'C', folders[0])
      rec.tasks.C = { id: c.taskId, title: c.title, sid: c.sessionId }
      rec.sessions.C = { sid: c.sessionId, answer: c.answer }
      fs.writeFileSync(w.hold, '')
      const postC = await w.api('POST', `/api/v1/tasks/${c.taskId}/transfer`, { model: 'sonnet', wait_ms: 3_000 })
      old.transferC = { status: postC.status, json: postC.json ?? postC.text.slice(0, 400) }
      let newC = null
      for (const deadline = Date.now() + 90_000; Date.now() < deadline && !(newC && fs.existsSync(w.held)); await sleep(1_000)) {
        newC = (await allTasks(w)).find((t) => t.transferred_from === c.taskId) ?? null
      }
      const srcC = await rawTask(w, c.taskId)
      old.heldForkStart = fs.existsSync(w.held)
      check('old', 'the older Transfer of C stopped mid-fork: still running, new task pending with its transfer id, source open and unlinked',
        postC.status === 202 && postC.json?.state === 'running' && old.heldForkStart && !!newC && newC.transfer_state === 'pending'
          && newC.transfer?.id === postC.json?.transferId && srcC?.phase !== 'COMPLETE' && srcC?.transferred_to === undefined,
        { response: old.transferC, heldForkStart: old.heldForkStart, newC: pick(newC), source: pick(srcC) })
      if (newC) {
        // The fork's session the older release linked before its CLI started, if it did.
        rec.tasks.newC = { id: newC.id, title: newC.title, ...(newC.session_id ? { sid: newC.session_id } : {}) }
        rec.pending.push({ from: 'C', to: 'newC', transferId: newC.transfer?.id })
      }
      old.beforeStop = {}
      for (const [k, t] of Object.entries(rec.tasks)) old.beforeStop[k] = pick(await rawTask(w, t.id))
      check('old', 'the older release still healthy after its Transfers', (await w.api('GET', '/api/system/health')).status === 200, {})
      noServerErrors('old')
    } finally {
      // Stopped while C's fork waits: the shutdown's SIGTERM to its process group ends the held start,
      // and the hold goes whatever the shutdown did, so the shim never waits on.
      try { await w.shutdown() } finally { fs.rmSync(w.hold, { force: true }) }
    }
    // What 0.6.50 left once it stopped (its stop path may have written C's tasks), read from its store.
    old.wrote = readStoreTasks(path.join(w.walnutHome, 'tasks/tasks.sqlite'), rec.tasks)
    for (const p of rec.pending) {
      const [src, dst] = [old.wrote[p.from], old.wrote[p.to]]
      Object.assign(p, { fromPhase: src?.phase, toPhase: dst?.phase, toError: dst?.transfer?.error })
      check('old', `${p.to} once 0.6.50 stopped mid-fork: still pending with its transfer id, ${p.from} open and unlinked`,
        dst?.transfer_state === 'pending' && dst?.transfer?.id === p.transferId && dst?.transferred_from === rec.tasks[p.from].id
          && !!src && src.phase !== 'COMPLETE' && src.transferred_to === undefined, { source: src, target: dst })
    }
    old.how = { A: 'real 0.6.50 Transfer (replay)', B: 'real 0.6.50 Transfer (native fork, confirmed)', C: 'real 0.6.50 Transfer (native fork), server stopped while the rehearsal held its CLI start' }

    // ── main: this tree serves the same home ──
    w = walnutOn(work, mainBin, 'main', report)
    const up = report.phases.main = {}
    try {
      await w.start()
      up.status = (await w.api('GET', '/api/v1/status')).json?.version
      await judge(w, 'main', rec, check)
      // An in-task transfer of the task the older Transfer made, to a third folder, with words typed in
      // the dialog (without them the new session waits for the user and has no turn to judge).
      const before = await rawTask(w, rec.tasks.newA.id)
      const next = ask('inTask', nonce())
      up.inTask = await transfer(w, rec.tasks.newA.id, { cwd: folders[2], message: next.text })
      const j = up.inTask.final.json ?? {}
      check('main', 'in-task transfer of newA keeps the task', up.inTask.final.status === 200 && j.sameTask === true && j.taskId === rec.tasks.newA.id, up.inTask)
      const sid = j.sessionId
      check('main', 'in-task transfer started a new session', !!sid && sid !== before?.session_id, { before: before?.session_id, after: sid, switchState: j.switchState })
      if (sid) {
        rec.sessions.inTask = { sid, answer: next.answer }
        rec.tasks.newA.sidBefore = rec.tasks.newA.sid
        rec.tasks.newA.sid = sid
        const said = await waitAssistant(w, sid, (t) => t.includes(next.answer)).catch((err) => ({ error: err.message }))
        check('main', 'the in-task session answered the typed words', typeof said === 'string', said)
        const rec2 = (await w.api('GET', `/api/sessions/${sid}`)).json?.session
        up.inTaskSession = { cwd: rec2?.cwd, taskId: rec2?.taskId, taskCwd: (await rawTask(w, rec.tasks.newA.id))?.cwd }
        check('main', 'the in-task session runs in the folder picked', rec2?.cwd === folders[2] && rec2?.taskId === rec.tasks.newA.id, up.inTaskSession)
      }
      const after = await rawTask(w, rec.tasks.newA.id)
      up.newAAfter = pick(after)
      check('main', 'newA after the in-task transfer: same title, its session, its old marker', after?.title === rec.tasks.newA.title && after?.session_id === sid && after?.transferred_from === rec.tasks.A.id, up.newAAfter)
      noServerErrors('main')
    } finally { await w.shutdown() }

    // ── back: the older release serves the home this tree wrote ──
    report.phases.back = { rollbackCheck: await rollbackCheck(older, path.join(work, HOME_NAME, 'home/.open-walnut')) }
    check('back', `the rollback check lets ${older.version} back on the home this tree wrote`, report.phases.back.rollbackCheck.passes && report.phases.back.rollbackCheck.result?.checked === true, report.phases.back.rollbackCheck)
    w = walnutOn(work, older.launcher, 'back', report)
    try {
      await w.start()
      report.phases.back.status = (await w.api('GET', '/api/v1/status')).json?.version
      check('back', `the older release serves the home this tree wrote (${report.phases.back.status})`, report.phases.back.status === older.version, report.phases.back)
      await judge(w, 'back', rec, check)
      const newA = await rawTask(w, rec.tasks.newA.id)
      report.phases.back.newA = pick(newA)
      check('back', 'the task this tree transferred in place opens on its new session', !!newA && !!rec.sessions.inTask && newA.session_id === rec.sessions.inTask.sid, pick(newA))
      noServerErrors('back')
    } finally { await w.shutdown() }
  } catch (err) { finish(err) }
  finish()
}

await main()
