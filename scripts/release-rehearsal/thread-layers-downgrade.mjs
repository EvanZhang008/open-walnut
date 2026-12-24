#!/usr/bin/env bun
/**
 * Threads at any depth (src/core/org/thread-layers.ts, experiment threads_layers) rehearsed against a
 * REAL older release from the registry, which keeps one level: may a person who runs this tree go back
 * one release, write there, and come forward again with every thread and every message?
 *
 *   bun scripts/release-rehearsal/thread-layers-downgrade.mjs [--older <version>|latest] [--out <dir>]
 *
 * For each storage (the JSON files, the Threads database) this tree writes a node: a chain six levels
 * deep with a closed thread in its middle, a parent that only groups two chains, one that groups
 * nothing any more, a named parent an older release stored, plain threads, Unicode. Then, on copies:
 *
 *   back      the older release serves it: reads the list, then writes as a person does (a message on
 *             the deepest thread, a move of one thread under another, its write that flattens).
 *   forward   this tree again on what that left: reads it, moves a thread two levels down.
 *
 * Judged: the older release opens and lists every thread; no thread, title or message differs after
 * either step but for what was written; every parent it stores is the top of the chain it had. What
 * was lost is written out link by link. `aged`: the same with the closed parents closed ten days ago,
 * which this tree keeps (a thread is under them) and the older release's own week deletes: what goes
 * is recorded, and judged to be only those.
 * `own`: no byte of this tree's. The older release writes a parent, an open thread under it and the
 * parent's close, the close is set ten days back, and the older release reads and writes it again: does
 * its own week delete that parent? Recorded, and judged only by the child, which must stay.
 * Evidence: <out>/thread-layers-downgrade.json.
 */
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { IsolatedWalnut } from './walnut.mjs'
import { installOlder, olderManifest } from './mixed-leader-host.mjs'

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const FLAGS = { threads_layers: true, threads_requests: true, threads_conversation_status: true }
const configOf = (mode) => `version: 1\nexperimental:\n${Object.entries({ ...FLAGS, threads_sqlite: mode === 'sqlite' }).map(([k, v]) => `  ${k}: ${v}`).join('\n')}\n`
const DAY = 86_400_000
const ago = (ms) => new Date(Date.now() - ms).toISOString()
const id = (n) => `th-${n.toString(16).padStart(12, '0')}`
const OLD_NAME = 'tp-00000000abcd'

/** A thread of the garden: his question, the node's answer, and a second message, some of it Unicode. */
function thread(n, title, extra = {}) {
  const msg = (k, text, answer) => ({ id: `tm-${(n * 16 + k).toString(16).padStart(12, '0')}`, at: ago(3 * DAY - n * 60_000 - k * 1000), text, via: 'chat', ...(answer ? { answer: { text: answer, at: ago(3 * DAY - n * 60_000 - 5000) } } : {}) })
  return {
    id: id(n), title, titled: true, state: 'answered', createdAt: ago(3 * DAY), updatedAt: ago(2 * DAY - n * 60_000), by: 'human',
    messages: [msg(1, `${title}? \u4e2d\u6587 \ud83c\udf31`, `The answer about ${title}.`), msg(2, `And how much for ${title}?`)], ...extra,
  }
}

// -- This tree's side, in a child whose OPEN_WALNUT_HOME is the rehearsal's home --

async function dump(node) {
  const { readThreads } = await import(path.join(repo, 'src/core/org/threads-store.ts'))
  const { statusTree } = await import(path.join(repo, 'src/core/org/thread-status5.ts'))
  const { threads } = await readThreads(node)
  const status = statusTree(threads, Date.now())
  return Object.fromEntries(threads.map((t) => [t.id, {
    title: t.title, group: !!t.group, closed: !!t.closed, parent: t.branchOf?.id ?? null, parentName: t.branchOf?.name ?? null,
    words: t.messages.map((m) => [m.id, m.text, m.answer?.text ?? null]), status: status.get(t.id)?.tree ?? null,
  }]))
}

async function phase(name, args) {
  const home = process.env.OPEN_WALNUT_HOME
  const { WALNUT_HOME } = await import(path.join(repo, 'src/constants.ts'))
  if (!home || WALNUT_HOME !== home) throw new Error(`refusing: home ${WALNUT_HOME} is not ${home}`)
  const store = await import(path.join(repo, 'src/core/org/threads-store.ts'))
  const parents = await import(path.join(repo, 'src/core/org/thread-parents.ts'))
  const { threadsLayersOn } = await import(path.join(repo, 'src/core/org/thread-layers-switch.ts'))
  const { useThreadsDb } = await import(path.join(repo, 'src/core/org/threads-backend.ts'))
  const { flushThreadsExports } = await import(path.join(repo, 'src/core/org/threads-sync.ts'))
  if (!await threadsLayersOn()) throw new Error('threads_layers is off in the rehearsal home')
  const out = { db: await useThreadsDb() }
  let node = args.node
  const under = (child, parent) => store.patchThread(node, child, { branch_of: parent }, 'human')
  if (name === 'write') {
    const { ensureProjectLead } = await import(path.join(repo, 'src/core/org/org-store.ts'))
    node = (await ensureProjectLead('Garden')).id
    const names = ['Garden plan', 'Raised beds', 'Soil', 'Compost mix', 'Sand', 'Sieve', 'Tomato seeds', 'Seed trays', 'Tulip bulbs', 'Tool shed', 'Hose', 'Fence']
    await store.writeThreadsFor(node, (cur) => ({ file: { ...cur, threads: [...cur.threads, ...names.map((t, i) => thread(i + 1, t))] }, out: null }))
    // Six levels: Garden plan > Raised beds > Soil > Compost mix > Sand > Sieve.
    for (let i = 2; i <= 6; i++) await under(id(i), id(i - 1))
    // A grouping parent over two chains, under the tool shed; and one its only thread left.
    const orders = await parents.nameThreadParent(node, 'Spring orders', [id(7), id(9)], 'human')
    await under(id(8), id(7))
    await under(orders.parent.id, id(10))
    const empty = await parents.nameThreadParent(node, 'Old list', [id(12)], 'human')
    await under(id(12), '')
    // The middle of the deep chain is Done, with everything below it still open.
    const closedAt = args.aged ? ago(10 * DAY) : ago(DAY)
    await store.writeThreadsFor(node, (cur) => ({ file: { ...cur, threads: cur.threads.map((t) => (t.id === id(3) ? { ...t, closed: { how: 'acked', at: closedAt, by: 'human' } }
      : args.aged && t.id === orders.parent.id ? { ...t, closed: { ...t.closed, at: closedAt } } : t)) }, out: null }))
    // As an older release stored a named parent; this tree's next write makes it a thread.
    await store.writeThreadsFor(node, (cur) => ({ file: { ...cur, threads: cur.threads.map((t) => (t.id === id(11) ? { ...t, branchOf: { id: OLD_NAME, name: 'Water', by: 'agent', at: ago(DAY), via: 'said' } } : t)) }, out: null }))
    Object.assign(out, { node, groups: { orders: orders.parent.id, empty: empty.parent.id } })
  }
  if (name === 'forward') {
    out.before = await dump(node)
    await under(id(12), id(6))
    await under(id(6), id(8))
  }
  out.threads = await dump(node)
  await flushThreadsExports()
  return out
}

function child(name, home, args = {}) {
  const file = path.join(home, `.phase-${name}.json`)
  return new Promise((resolve, reject) => {
    const kid = spawn(process.execPath, [fileURLToPath(import.meta.url), '--phase', name, '--phase-out', file, '--phase-args', JSON.stringify(args)], {
      cwd: repo, stdio: ['ignore', 'inherit', 'pipe'],
      env: { ...process.env, OPEN_WALNUT_HOME: home, NODE_ENV: 'test', WALNUT_LOG_LEVEL: 'warn', WALNUT_DAEMON_DIR: path.join(home, '.daemon'), XDG_STATE_HOME: path.join(home, '.state') },
    })
    let err = ''
    kid.stderr.on('data', (d) => { err += String(d) })
    kid.on('exit', (code) => (code === 0 ? resolve(JSON.parse(fs.readFileSync(file, 'utf8'))) : reject(new Error(`${name} exited ${code}: ${err.slice(-2000)}`))))
  })
}

// -- The older release's side --

async function olderServes(work, name, older, fromHome, node) {
  const w = new IsolatedWalnut({ work, name, bin: older.launcher, extraEnv: { WALNUT_NO_AUTO_UPDATE: '1' } })
  fs.cpSync(fromHome, w.walnutHome, { recursive: true, filter: (f) => !/\/\.(daemon|state|phase)/.test(f) })
  const threads = `/api/v1/tasks/${node}/threads`
  const must = async (method, url, body) => {
    const r = await w.api(method, url, body)
    if (r.status >= 300) throw new Error(`${older.version} answered ${r.status} to ${method} ${url}: ${JSON.stringify(r.json).slice(0, 400)}`)
    return r.json
  }
  const seen = {}
  try {
    await w.start()
    seen.opened = (await must('GET', threads)).threads.map((t) => ({ id: t.id, title: t.title, parent: t.branchOf?.id ?? null, closed: !!t.closed, messages: t.messages.length }))
    await must('POST', threads, { text: 'Written on the older release.', thread: id(6) })
    await must('PATCH', `${threads}/${id(12)}`, { branch_of: id(10) })
    seen.after = (await must('GET', threads)).threads.map((t) => ({ id: t.id, parent: t.branchOf?.id ?? null }))
    // Its threads files are written within a minute of a change; a stop writes what waits.
  } finally { await w.shutdown() }
  return { seen, home: w.walnutHome }
}

/** What the older release's own week does to a closed parent with an open thread under it, on data it wrote alone. */
async function olderOwn(out, work, older, mode) {
  const home = path.join(out, `home-own-${mode}`)
  fs.mkdirSync(home, { recursive: true })
  fs.writeFileSync(path.join(home, 'config.yaml'), configOf(mode))
  const open = (name, from) => {
    const w = new IsolatedWalnut({ work, name, bin: older.launcher, extraEnv: { WALNUT_NO_AUTO_UPDATE: '1' } })
    fs.cpSync(from, w.walnutHome, { recursive: true, filter: (f) => !/\/\.(daemon|state|phase)/.test(f) })
    const must = async (method, url, body) => {
      const r = await w.api(method, url, body)
      if (r.status >= 300) throw new Error(`${older.version} answered ${r.status} to ${method} ${url}: ${JSON.stringify(r.json).slice(0, 400)}`)
      return r.json
    }
    return { w, must }
  }
  const first = open(`own-write-${mode}`, home)
  let node; let parent; let kid
  try {
    await first.w.start()
    await first.must('POST', '/api/tasks', { title: 'Water the garden', project: 'Garden', source: 'local' })
    node = (await first.must('POST', '/api/v1/org/contact', { to: 'Garden' })).task.id
    const threads = `/api/v1/tasks/${node}/threads`
    parent = (await first.must('POST', threads, { text: 'Plan the raised beds' })).thread.id
    kid = (await first.must('POST', threads, { text: 'Which soil for the raised beds' })).thread.id
    await first.must('PATCH', `${threads}/${kid}`, { branch_of: parent })
    // Closed as a person closes a card nothing answered yet.
    await first.must('PATCH', `${threads}/${parent}`, { close: 'dropped' })
  } finally { await first.w.shutdown() }
  const file = path.join(first.w.walnutHome, 'org', 'threads', `${node}.json`)
  const stored = JSON.parse(fs.readFileSync(file, 'utf8'))
  const wrote = stored.threads.map((t) => ({ id: t.id, title: t.title, parent: t.branchOf?.id ?? null, closed: !!t.closed }))
  for (const t of stored.threads) if (t.id === parent) t.closed.at = ago(10 * DAY)
  fs.writeFileSync(file, JSON.stringify(stored))
  const second = open(`own-read-${mode}`, first.w.walnutHome)
  const ids = async () => (await second.must('GET', `/api/v1/tasks/${node}/threads`)).threads.map((t) => t.id)
  let opened; let after
  try {
    await second.w.start()
    opened = await ids()
    await second.must('POST', `/api/v1/tasks/${node}/threads`, { text: 'And how deep?', thread: kid })
    after = await ids()
  } finally { await second.w.shutdown() }
  const problems = after.includes(kid) && wrote.find((t) => t.id === kid)?.parent === parent ? [] : ['the open thread under the closed parent is not there']
  const keeps = { read: opened.includes(parent), afterWrite: after.includes(parent) }
  process.stdout.write(`${problems.length ? 'x' : 'ok'} own-${mode}: ${older.version} on its own data, a parent closed ten days ago with an open thread under it: ${keeps.read ? 'listed' : 'not listed'} at the first read, ${keeps.afterWrite ? 'kept' : 'deleted'} after a write\n`)
  return { label: `own-${mode}`, wrote, keeps, lost: { threads: keeps.afterWrite ? [] : [{ id: parent }], links: [] }, problems }
}

/** The top of `x`'s chain. */
function topOf(threads, x) {
  let at = threads[x]?.parent
  while (at && threads[at]?.parent) at = threads[at].parent
  return at ?? null
}

async function rehearse(out, work, older, mode, aged) {
  const label = `${mode}${aged ? '-aged' : ''}`
  const problems = []
  const home = path.join(out, `home-${label}`)
  fs.mkdirSync(home, { recursive: true })
  fs.writeFileSync(path.join(home, 'config.yaml'), configOf(mode))
  const wrote = await child('write', home, { aged })
  if (wrote.db !== (mode === 'sqlite')) problems.push(`the rehearsal wanted ${mode} and this tree used ${wrote.db ? 'the database' : 'the files'}`)
  const was = wrote.threads
  const water = Object.keys(was).find((x) => was[x].title === 'Water')
  // What the older release's own week may delete: the closed parents this tree kept because a thread is under them.
  const ages = aged ? [id(3), wrote.groups.orders] : []
  const { seen, home: back } = await olderServes(work, `older-${label}`, older, home, wrote.node)
  const opened = new Set(seen.opened.map((t) => t.id))
  for (const x of Object.keys(was)) if (!opened.has(x) && !ages.includes(x)) problems.push(`${older.version} does not list ${x} "${was[x].title}"`)
  const forward = await child('forward', back, { node: wrote.node })
  const now = forward.before
  const lost = { threads: [], links: [] }
  for (const [x, t] of Object.entries(was)) {
    const n = now[x]
    if (!n) { lost.threads.push({ id: x, title: t.title, group: t.group, messages: t.words.length }); if (!ages.includes(x)) problems.push(`lost thread ${x} "${t.title}"`); continue }
    if (n.title !== t.title || n.group !== t.group) problems.push(`${x}: title or mark changed: ${JSON.stringify([t.title, t.group, n.title, n.group])}`)
    const words = x === id(6) ? n.words.slice(0, t.words.length) : n.words
    if (JSON.stringify(words) !== JSON.stringify(t.words)) problems.push(`${x} "${t.title}": its messages changed`)
    if (x !== id(12) && n.parent !== t.parent) {
      lost.links.push({ id: x, title: t.title, was: t.parent, now: n.parent })
      if (n.parent !== topOf(was, x) && !ages.length) problems.push(`${x} "${t.title}": its parent is ${n.parent}, not the top of its chain ${topOf(was, x)}`)
    }
  }
  if (now[id(6)]?.words.at(-1)?.[1] !== 'Written on the older release.') problems.push('the message written on the older release is not there')
  if (forward.threads[id(12)]?.parent !== id(6) || forward.threads[id(6)]?.parent !== id(8)) problems.push('this tree no longer nests on what the older release left')
  process.stdout.write(`${problems.length ? 'x' : 'ok'} ${label}: ${Object.keys(was).length} threads, lost ${lost.threads.length} thread(s) and ${lost.links.length} level(s) of depth\n${problems.map((p) => `   ${p}\n`).join('')}`)
  return { label, water, wrote, older: seen, forward, lost, problems }
}

async function main() {
  const argv = process.argv.slice(2)
  const arg = (k, d) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : d }
  if (arg('--phase')) {
    fs.writeFileSync(arg('--phase-out'), JSON.stringify(await phase(arg('--phase'), JSON.parse(arg('--phase-args', '{}')))))
    process.exit(0)
  }
  const out = path.resolve(arg('--out', fs.mkdtempSync(path.join(os.tmpdir(), 'thread-layers-downgrade.'))))
  const work = path.join(out, 'work')
  fs.mkdirSync(work, { recursive: true })
  const older = await installOlder(work, await olderManifest(arg('--older', 'latest')))
  const report = { at: new Date().toISOString(), older: older.version, runs: [] }
  for (const mode of ['json', 'sqlite']) for (const aged of [false, true]) report.runs.push(await rehearse(out, work, older, mode, aged))
  for (const mode of ['json', 'sqlite']) report.runs.push(await olderOwn(out, work, older, mode))
  fs.writeFileSync(path.join(out, 'thread-layers-downgrade.json'), JSON.stringify(report, null, 2))
  for (const r of report.runs) process.stdout.write(`${r.label} lost: ${JSON.stringify(r.lost)}\n`)
  process.stdout.write(`older release ${older.version}; evidence ${out}/thread-layers-downgrade.json\n`)
  process.exit(report.runs.some((r) => r.problems.length) ? 1 : 0)
}
await main()
