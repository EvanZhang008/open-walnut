#!/usr/bin/env bun
/**
 * A private or keyed task a host made while the primary was away (offline-journal-core.ts lineKindOf),
 * rehearsed against the published release, which knows neither mark: a person puts that release back, on
 * the primary and on the host, before the primary took the host's journal, and later comes forward again.
 *
 *   bun scripts/release-rehearsal/keyed-create-downgrade.mjs [--ref <commit>] [--out <dir>]
 *
 * `--ref`: the older version's commit (default: the newest `release: x.y.z` of this branch's history). Its
 * tree is taken from git, and its own process manager code (offline-host-core, offline-journal-core) and
 * its own drain (offline-handover, the task store, the session tracker) run in processes of their own, on
 * the journal files and the home this tree wrote. Made-up data, a temp dir, no port, no real host.
 *
 *   write     this tree: a home with a project an outside service holds, and a host's journal with plain
 *             changes, a private keyed create, its session, changes and part of it, a private one with no
 *             key. `handed`: a drain was given all of it before, and its ack never came.
 *   back      the older pair: drains, takes a change made on the host under it, drains again after its
 *             process manager started anew.
 *   forward   this tree again: drains.
 *
 * Judged: under the older pair no task of the held ones exists, nothing of them went to the service, no
 * session of them is refused, no letter names them, and every held record is in the file; the plain ones
 * landed. Forward: each held task is there once, private, never sent, with its session and its changes, and
 * the journal is empty. `control`: the same with the held records under their plain kinds (what the file
 * would say without this rule): the older pair must make the private task and send it out, or this
 * rehearsal could not have seen it. Evidence: <out>/keyed-create-downgrade.json.
 */
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const arg = (name) => { const i = process.argv.indexOf(`--${name}`); return i === -1 ? undefined : process.argv[i + 1] }
const PROJECT = 'Garden beds'
const SERVICE = 'tracker'
const JOB = { kind: 'plugin-job', plugin: 'garden', job: 'worker' }
const RUN = 'cccccccc-3333-4333-8333-333333333333'
const PRIVATE = 'mjsprivate-0001'
const KEY = 'garden:bed-1'

// -- One phase, in a process of its own: every import comes from the tree it is given --

async function phase({ tree, name, journalDir, facts = {} }) {
  const load = (file) => import(path.join(tree, file))
  const { WALNUT_HOME } = await load('src/constants.ts')
  if (WALNUT_HOME !== process.env.OPEN_WALNUT_HOME) throw new Error(`refusing: home ${WALNUT_HOME} is not the rehearsal's`)
  const { JHOME, SID_A, journalHost, journalLines, jslice } = await load('tests/helpers/offline-journal-harness.ts')
  const tasks = await load('src/core/task-manager.ts')
  const { registry } = await load('src/core/integration-registry.ts')
  const sent = []
  const nothing = async () => {}
  const names = ['deleteTask', 'updateTitle', 'updateDescription', 'updateSummary', 'updateNote', 'updateConversationLog', 'updatePriority', 'updatePhase', 'updateDueDate', 'updateProject', 'updateDependencies', 'associateSubtask', 'disassociateSubtask', 'syncPoll']
  registry.register(SERVICE, {
    id: SERVICE, name: SERVICE, config: {}, migrations: [], httpRoutes: [],
    sync: {
      ...Object.fromEntries(names.map((n) => [n, nothing])),
      pushTask: async (t) => { sent.push(t.title); return { serverTimestamp: new Date().toISOString() } },
      createTask: async (t) => { sent.push(t.title); return { [SERVICE]: { id: `remote-${t.id}` } } },
    },
  })
  const clock = { now: Date.now() }
  const start = (drains) => { const h = journalHost(journalDir, clock, drains ? { drains } : {}); h.host.configure(jslice()); return h.host }
  const op = (host, name, args, { actor = JOB, base = {} } = {}) => {
    const r = host.handleFollower(JHOME, { op: name, args, actor, base })
    if (r.ok !== true) throw new Error(`${name} on the host: ${JSON.stringify(r)}`)
    return r.result.seq
  }

  if (name === 'write') {
    const { APPLIED_V2_KINDS } = await load('src/core/offline-merge/apply-v2.ts')
    const { createdByKey, taskIdForKey } = await load('src/core/task-create-key.ts')
    await tasks.ensureProject(PROJECT, SERVICE)
    const { task } = await tasks.addTask({ title: 'Garden plan', project: PROJECT })
    const drains = [...APPLIED_V2_KINDS, 'plugin-job-actor', 'task-start', 'device-actor', 'task-create-keyed']
    const host = start(drains)
    const id = taskIdForKey(KEY)
    const words = { title: 'Water bed 1' }
    op(host, 'task_update', { id: task.id, title: 'Garden plan, before' }, { base: { title: 'Garden plan' } })
    const held = [
      op(host, 'task_create', { id, ...words, project: PROJECT, private: true, created_by_key: createdByKey(KEY, words, words), create_key: KEY }),
      op(host, 'task_create', { id: PRIVATE, title: 'Water bed 2', project: PROJECT, private: true }),
      host.noteSession(JHOME, { kind: 'session', sid: RUN, taskId: id, host: 'devbox', cwd: '/srv/garden', run: 'task', mode: 'auto', title: 'Water it', firstMessage: 'water it', startedAt: clock.now }, undefined, JOB).result.seq,
      op(host, 'task_update', { id, priority: 'important' }, { base: { priority: 'none' } }),
      op(host, 'task_create', { id: 'mjschild-000001', title: 'Water bed 1, the far end' }, { actor: { kind: 'session', sid: RUN } }),
    ]
    op(host, 'task_create', { id: 'mjsplain-000001', title: 'Water bed 3', project: PROJECT, not_local: true })
    if (facts.handed) host.drain(JHOME, drains)
    Object.assign(facts, { plan: task.id, id, held })
  } else {
    const { runOfflineHandover, _setHandoverBackoffForTesting } = await load('src/core/offline-handover.ts')
    _setHandoverBackoffForTesting([1, 1])
    const drain = (host) => runOfflineHandover({
      hostKey: 'devbox', journalV2: true, rescue: nothing,
      send: async (cmd, p = {}) => {
        if (cmd === 'offline.drain') return { ok: true, ...host.drain(JHOME, p.kinds, p.after === undefined ? undefined : { after: p.after }) }
        if (cmd === 'offline.ack') return { ok: true, ...host.ack(JHOME, p) }
        return { ok: true }
      },
    })
    const first = start()
    await drain(first)
    if (name !== 'forward') op(first, 'task_update', { id: facts.plan, priority: 'important' }, { actor: { kind: 'session', sid: SID_A }, base: { priority: 'none' } })
    await drain(start())
  }

  await tasks.settleBackgroundPushes()
  const { getSessionByClaudeId } = await load('src/core/session-tracker.ts')
  const { conflictDir, readConflictLog } = await load('src/core/offline-merge/conflict-log.ts')
  const letters = fs.existsSync(conflictDir()) ? fs.readdirSync(conflictDir()).filter((f) => f.endsWith('.json')).flatMap((f) => readConflictLog(f.slice(0, -5))?.entries ?? []) : []
  const lines = journalLines(journalDir).map((l) => JSON.parse(l))
  const gone = new Set(lines.flatMap((l) => l.ack ?? []))
  return {
    ...facts, sent, letters: letters.map((e) => ({ kind: e.kind, taskId: e.taskId, sessionId: e.sessionId, reason: e.reason })),
    tasks: (await tasks.listTasks()).map((t) => ({ id: t.id, title: t.title, priority: t.priority, source: t.source, hold: t.sync_hold?.state, parent: t.parent_task_id, sessions: t.session_ids ?? [] })),
    session: (await getSessionByClaudeId(RUN))?.taskId ?? null,
    waiting: lines.filter((l) => l.seq && l.kind && !gone.has(l.seq)).map((l) => ({ seq: l.seq, kind: l.kind })),
  }
}

function child(work, spec) {
  const out = path.join(work, `${spec.label}.json`)
  return new Promise((resolve, reject) => {
    const kid = spawn(process.execPath, [fileURLToPath(import.meta.url), '--phase', JSON.stringify({ ...spec, out })], {
      cwd: spec.tree, stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, OPEN_WALNUT_HOME: spec.home, NODE_ENV: 'test', WALNUT_LOG_LEVEL: 'warn', WALNUT_DAEMON_DIR: path.join(spec.home, '.daemon'), XDG_STATE_HOME: path.join(spec.home, '.state') },
    })
    let said = ''
    for (const s of [kid.stdout, kid.stderr]) s.on('data', (d) => { said += String(d) })
    kid.on('exit', (code) => (code === 0 ? resolve(JSON.parse(fs.readFileSync(out, 'utf8'))) : reject(new Error(`${spec.label} exited ${code}: ${said.slice(-3000)}`))))
  })
}

/** The older version's tree, from git, with this checkout's installed packages. */
function olderTree(work, ref) {
  const dir = path.join(work, 'older')
  fs.mkdirSync(dir)
  const tar = path.join(work, 'older.tar')
  for (const [cmd, ...args] of [['git', 'archive', '-o', tar, ref, 'src', 'packages', 'tests/helpers', 'package.json', 'tsconfig.json'], ['tar', '-xf', tar, '-C', dir]]) {
    const r = spawnSync(cmd, args, { cwd: repo, encoding: 'utf8' })
    if (r.status !== 0) throw new Error(`${cmd} ${args[0]}: ${r.stderr}`)
  }
  fs.symlinkSync(fs.realpathSync(path.join(repo, 'node_modules')), path.join(dir, 'node_modules'))
  return dir
}

async function main() {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'keyed-create-downgrade-'))
  const newest = spawnSync('git', ['log', '-1', '--format=%H', '--grep', '^release: [0-9]'], { cwd: repo, encoding: 'utf8' })
  const ref = arg('ref') ?? newest.stdout.trim()
  if (!ref) throw new Error(`no release commit found: name one with --ref (${newest.stderr})`)
  const older = olderTree(work, ref)
  const version = JSON.parse(fs.readFileSync(path.join(older, 'package.json'), 'utf8')).version
  const failed = []
  const judge = (label, ok, saw) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}`); if (!ok) failed.push({ label, saw }) }
  const evidence = { ref, version, runs: {} }

  for (const run of ['kept', 'handed', 'control']) {
    const home = path.join(work, run, 'home')
    const journalDir = path.join(work, run, 'host')
    for (const d of [home, journalDir]) fs.mkdirSync(d, { recursive: true, mode: 0o700 })
    const step = (name, tree, facts) => child(work, { label: `${run}-${name}`, name, tree, home, journalDir, facts })
    const wrote = await step('write', repo, { handed: run === 'handed' })
    const facts = { plan: wrote.plan, id: wrote.id, held: wrote.held }
    const file = path.join(journalDir, fs.readdirSync(journalDir).find((f) => /^journal-.*\.ndjson$/.test(f)))
    if (run === 'control') fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replaceAll('"kind":"keyed:', '"kind":"'))
    const back = await step('back', older, facts)
    const seen = evidence.runs[run] = { wrote, back }
    const titles = (r) => r.tasks.map((t) => t.title)
    const water = (list) => list.filter((t) => /^Water bed [12]/.test(t))
    if (run === 'control') {
      judge(`control: under their plain kinds ${version} makes the private tasks and sends them out`, water(titles(back)).length > 0 && water(back.sent).length > 0, { titles: titles(back), sent: back.sent })
      continue
    }
    judge(`${run}: ${version} makes none of the held tasks`, water(titles(back)).length === 0, titles(back))
    judge(`${run}: nothing of them goes to the outside service`, water(back.sent).length === 0, back.sent)
    judge(`${run}: their session is not refused, and no letter is written`, back.session === null && back.letters.length === 0, back.letters)
    judge(`${run}: every held record is still in the host's file, and only those`, JSON.stringify(back.waiting.map((w) => w.seq)) === JSON.stringify(wrote.held), back.waiting)
    judge(`${run}: the plain changes landed, one made under ${version} too`, titles(back).includes('Water bed 3') && back.tasks.some((t) => t.id === wrote.plan && t.title === 'Garden plan, before' && t.priority === 'important'), back.tasks)
    const forward = seen.forward = await step('forward', repo, facts)
    const of = (id) => forward.tasks.filter((t) => t.id === id)
    judge(`${run}: forward again, each held task is there once and private`, water(titles(forward)).length === 3 && [wrote.id, PRIVATE].every((id) => of(id).length === 1 && of(id)[0].source === 'local' && of(id)[0].hold === 'chosen'), forward.tasks)
    judge(`${run}: with its session, its change and its part`, forward.session === wrote.id && of(wrote.id)[0]?.sessions.includes(RUN) && of(wrote.id)[0]?.priority === 'important' && forward.tasks.some((t) => t.parent === wrote.id), forward.tasks)
    judge(`${run}: and nothing of them was sent, refused or left behind`, water(forward.sent).length === 0 && forward.letters.length === 0 && forward.waiting.length === 0, { sent: forward.sent, letters: forward.letters, waiting: forward.waiting })
  }

  const out = path.resolve(arg('out') ?? work)
  fs.mkdirSync(out, { recursive: true })
  fs.writeFileSync(path.join(out, 'keyed-create-downgrade.json'), `${JSON.stringify({ ...evidence, failed }, null, 2)}\n`)
  if (arg('out')) fs.rmSync(work, { recursive: true, force: true })
  console.log(`${failed.length ? `${failed.length} failed` : 'all held'} against ${version} (${ref.slice(0, 11)}); evidence: ${path.join(out, 'keyed-create-downgrade.json')}`)
  if (failed.length) console.log(JSON.stringify(failed, null, 2).slice(0, 6000))
  process.exit(failed.length ? 1 : 0)
}

const one = arg('phase')
if (one) {
  const spec = JSON.parse(one)
  fs.writeFileSync(spec.out, JSON.stringify(await phase(spec)))
  process.exit(0)
}
await main()
