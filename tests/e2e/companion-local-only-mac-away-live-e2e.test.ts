/**
 * A task its maker keeps local ("local only"), made on the real cloud companion while the Mac is away
 * (the world: tests/helpers/live-twin-mac.ts; only the Claude CLI is a mock), in a project that syncs to an
 * outside service. The service is a plugin on the Mac that writes down every call it gets:
 *
 *   phone ──► companion   local tasks by both create routes, one edited after, one with a subtask
 *   phone ──► companion   a launch, local by default (its session's start is the host's, not looked at here)
 *   dev box session S ──► companion   a local task by its task_create
 *   the Mac comes back and takes them.
 *
 * Every one of them is still local on the Mac, by its maker's choice, and nothing of it reached the service.
 * The control is an ordinary task made beside them: the service does get that one, so its silence says something.
 * An edit on the Mac afterwards sends nothing of them either.
 *
 * WALNUT_TWIN_COMPANION_REPO: a checkout the companion runs from (the build production's companion is on).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { liveWallsAvailable } from '../helpers/live-isolation.js'
import { gatewayCall } from '../helpers/live-daemon.js'
import { KEEPER, S, api, companionHearsMac, companionLeads, linkBothAliases, macGoes, macHoldsDevboxAgain, macIsUp, macReturns, phone, setupTwinMac, teardownTwinMac, waitFor, world, type Way } from '../helpers/live-twin-mac.js'

const SERVICE = 'harbourboard'
const PROJECT = 'Harbour'
type Row = { id: string; title: string; source: string; sync_hold?: { state: string; asked?: string; target?: string }; ext?: Record<string, unknown> }

const callsFile = (): string => path.join(world.primary.data, 'plugins', SERVICE, 'calls.jsonl')
/** Every call the outside service got, whole lines (a task's id and words are in them). */
const calls = (): string[] => { try { return fs.readFileSync(callsFile(), 'utf8').split('\n').filter(Boolean) } catch { return [] } }
const reached = (words: string): string[] => calls().filter((l) => l.includes(words))

/** The plugin: each of its sync methods writes its name and what it was given. */
async function installService(data: string): Promise<void> {
  const dir = path.join(data, 'plugins', SERVICE)
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({
    id: SERVICE, name: 'Harbour board', description: 'A made-up outside service that records every call.', version: '1.0.0',
    apiVersion: 1, engines: { walnut: '>=0.0.0' }, server: 'server.mjs',
  }))
  fs.writeFileSync(path.join(dir, 'server.mjs'), `
import fs from 'node:fs'
const FILE = ${JSON.stringify(path.join(dir, 'calls.jsonl'))}
const names = ['createTask', 'deleteTask', 'updateTitle', 'updateDescription', 'updateSummary', 'updateNote', 'updateConversationLog', 'updatePriority',
  'updatePhase', 'updateDueDate', 'updateProject', 'updateDependencies', 'associateSubtask', 'disassociateSubtask', 'pushTask']
const sync = { syncPoll: async () => {} }
for (const name of names) sync[name] = async (...given) => {
  fs.appendFileSync(FILE, JSON.stringify({ name, given }) + '\\n')
  return name === 'pushTask' ? { serverTimestamp: new Date().toISOString() } : null
}
export function activate(walnut) { walnut.registry.sync(sync) }
export function deactivate() {}
`)
}

const post = async (route: string, body: Record<string, unknown>): Promise<Row> => {
  const r = await phone(route, { method: 'POST', body: JSON.stringify(body) })
  expect(r.status, `${route}: ${r.text.slice(0, 400)}`).toBe(201)
  return r.json.task as Row
}
/**
 * The checkout and commit each part really runs, read off its live process: the source file it was started
 * with, or its working directory (a server's boot script sits in the temp base and imports from there).
 */
function whatRuns(): string[] {
  const git = (repo: string, ...args: string[]): string => execFileSync('git', ['--no-optional-locks', '-C', repo, ...args], { encoding: 'utf8' }).trim()
  return ([['companion', world.companion.server], ['Mac', world.primary.server], ['host', world.devbox.owned]] as const).map(([part, o]) => {
    const argv = fs.readFileSync(`/proc/${o!.pid}/cmdline`, 'utf8').split('\0')
    const source = argv.find((a) => a.includes('/src/providers/'))
    const repo = source ? source.slice(0, source.indexOf('/src/providers/')) : fs.readlinkSync(`/proc/${o!.pid}/cwd`)
    const edited = git(repo, 'status', '--porcelain', '--', 'src').split('\n').filter(Boolean).length
    return `${part}: commit ${git(repo, 'rev-parse', '--short=12', 'HEAD')}, ${edited} edited files under src, pid ${o!.pid}, from ${repo}`
  })
}

const onMac = async (id: string): Promise<Row | undefined> => (await api(world.primary, `/api/tasks/${id}`)).json.task

describe.skipIf(!liveWallsAvailable())('a local-only task made on the companion while the Mac is away', () => {
  beforeAll(() => setupTwinMac('wlo-', `
    const { registry } = await import(src('src/core/integration-registry.ts'))
    for (let i = 0; i < 200 && !registry.has('${SERVICE}'); i++) await new Promise((r) => setTimeout(r, 100))
    if (!registry.has('${SERVICE}')) { process.stderr.write('REFUSING: the outside service did not load\\n'); process.exit(4) }
    await tm.ensureProject('${PROJECT}', '${SERVICE}')
  `, {
    prepareMac: installService, macConfig: ['plugins:', `  ${SERVICE}:`, '    enabled: true'],
    ...(process.env.WALNUT_TWIN_COMPANION_REPO ? { companionRepo: process.env.WALNUT_TWIN_COMPANION_REPO } : {}),
  }), 400_000)
  afterAll(() => teardownTwinMac(), 600_000)

  it.each<Way>(['asleep', 'offline'])('the Mac %s: each is still local on the Mac by its maker\'s choice, and none of it reached the outside service', async (way) => {
    if (way === 'asleep') { await macIsUp(); await linkBothAliases() }
    for (const line of whatRuns()) process.stdout.write(`companion-local-only: ${way}: ${line}\n`)
    // The service is up and takes a task of this project made on the Mac itself.
    await api(world.primary, '/api/tasks', { method: 'POST', body: JSON.stringify({ title: `Made at the Mac ${way}`, project: PROJECT }) })
    await waitFor(() => reached(`Made at the Mac ${way}`).length > 0, 60_000, 'the outside service to take a task made on the Mac')
    await macGoes(way)
    await waitFor(async () => !(await companionHearsMac()), 120_000, 'the companion to know the Mac does not answer')
    await waitFor(async () => (await companionLeads()).some((l) => l.host === KEEPER), 120_000, 'the companion to lead the dev box')

    const web = await post('/api/tasks', { title: `Private berth ${way}`, project: PROJECT, source: 'local' })
    const app = await post('/api/v1/tasks', { title: `Private mooring ${way}`, project: PROJECT, local: true })
    const child = await post('/api/tasks', { title: `Private rope ${way}`, project: PROJECT, source: 'local', parent_task_id: web.id })
    expect((await phone(`/api/tasks/${app.id}`, { method: 'PATCH', body: JSON.stringify({ title: `Private mooring moved ${way}`, note: `Private words ${way}` }) })).status).toBe(200)
    const said = await gatewayCall(world.devbox, S, 'task_create', { title: `Private crane ${way}`, project: PROJECT, group_id: '', local: true, record_only: true, user_words: `keep it in ${PROJECT}` })
    expect(said, JSON.stringify(said).slice(0, 700)).toMatchObject({ ok: true })
    // A launch names no sync choice: local by default, as on the Mac.
    const launch = await phone('/api/sessions/quick-start', { method: 'POST', body: JSON.stringify({ message: `Private launch ${way}`, taskTitle: `Private launch ${way}`, project: PROJECT, host: KEEPER, cwd: world.devbox.dir }) })
    expect(launch.status, launch.text.slice(0, 500)).toBe(200)
    const plain = await post('/api/tasks', { title: `Open tide table ${way}`, project: PROJECT })

    const before = calls().length
    await macReturns(way)
    await macHoldsDevboxAgain()
    await waitFor(() => reached(`Open tide table ${way}`).length > 0, 180_000, 'the ordinary task to reach the outside service')
    const mine = [web.id, app.id, child.id, String((said as { result?: { id?: string } }).result?.id), String(launch.json.taskId)]
    for (const id of mine) await waitFor(async () => Boolean(await onMac(id)), 120_000, `${id} on the Mac`)
    await waitFor(async () => (await onMac(app.id))?.title === `Private mooring moved ${way}`, 60_000, 'the edit on the Mac')

    const all = ((await api(world.primary, '/api/tasks')).json.tasks as Row[]).filter((t) => t.title.startsWith('Private') && t.title.endsWith(way))
    // What the service got of each, by the call's name: said before any check, so a failing run says it too.
    const got = (t: Row): string[] => [...new Set([...reached(t.id), ...reached(t.title)])].map((l) => (JSON.parse(l) as { name: string }).name)
    const tell = (when: string): void => {
      const leaked = all.filter((t) => got(t).length > 0)
      process.stdout.write(`companion-local-only: ${way}: ${when}: ${leaked.length} of ${all.length} local-only tasks reached the service; ${calls().length} calls in all (${before} before the Mac was back)\n`)
      for (const t of all) process.stdout.write(`companion-local-only: ${way}:   ${t.title}: source ${t.source}, hold ${t.sync_hold?.state ?? 'none'}, service got [${got(t).join(', ')}]\n`)
    }
    tell('after the Mac took them')
    expect(all.map((t) => t.id)).toEqual(expect.arrayContaining(mine))
    for (const t of all) {
      expect(t, t.title).toMatchObject({ source: 'local', sync_hold: { state: 'chosen', target: SERVICE } })
      expect(t.ext?.[SERVICE]).toBeUndefined()
    }
    // An edit on the Mac, and one more task of the project after it: the service takes only the second.
    for (const t of all) expect((await api(world.primary, `/api/tasks/${t.id}`, { method: 'PATCH', body: JSON.stringify({ description: 'Edited at the Mac' }) })).status).toBe(200)
    await api(world.primary, '/api/tasks', { method: 'POST', body: JSON.stringify({ title: `Later tide table ${way}`, project: PROJECT }) })
    await waitFor(() => reached(`Later tide table ${way}`).length > 0, 60_000, 'a later task to reach the outside service')
    tell('after an edit of each on the Mac')
    expect(reached('Private')).toEqual([])
    for (const t of all) expect(reached(t.id)).toEqual([])
    expect(await onMac(plain.id)).toMatchObject({ source: SERVICE })
  }, 900_000)
})
