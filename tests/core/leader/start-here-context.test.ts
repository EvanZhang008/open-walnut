/**
 * A session the cloud companion starts on its own machine (src/core/leader/start-here.ts) is started as a
 * host's own Walnut server starts one there: from the same copies of the primary's data, the same
 * prompt, word for word, and the same mode, model and effort. The companion has settings of its own beside
 * the copy (its language, its switches): none of them may reach that session, and its own sessions
 * keep them.
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

const constants = createMockConstants('start-here-context') as Record<string, unknown> & { WALNUT_HOME: string }
const HOST = '__cloudbox__'
const CWD = path.join(constants.WALNUT_HOME, 'work')
const profile = { content: '# USER.md\n\n## Words\n\nWrite dates as day, month, year.\n', contentHash: 'h1', updatedAt: '2026-12-20T09:00:00.000Z' }
const KEYS = ['WALNUT_ROLE', 'WALNUT_PLACEMENT', 'WALNUT_HOST_KEY', 'WALNUT_CAPABILITIES', 'CLAUDE_CONFIG_DIR'] as const
const before = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]))
/** The primary's settings, as both copies hold them. */
const PRIMARY = [
  { key: 'experimental', value: { threads: true, task_threads: true, pure_leader: true } },
  { key: 'user_languages', value: { reply_language: 'French' } },
]

/** What `side` starts the task with, in a process of its own kind over the same copies. */
async function startOf(side: 'companion' | 'host'): Promise<{ start: Record<string, unknown>; ownLanguage: unknown }> {
  for (const k of KEYS.slice(0, 4)) delete process.env[k]
  if (side === 'host') Object.assign(process.env, { WALNUT_ROLE: 'replica', WALNUT_PLACEMENT: 'host', WALNUT_HOST_KEY: HOST })
  else process.env.WALNUT_CAPABILITIES = 'public-door,bridge-door,cloud-exec,backup-leader'
  vi.resetModules()
  vi.doMock('../../../src/constants.js', () => ({ ...constants, CLOUD_MODE: side === 'companion' }))
  vi.doMock('../../../src/core/companion-memory.js', async (original) => ({ ...await original<object>(), companionMemoryDoc: () => profile }))
  vi.doMock('../../../src/replica/host-copy-reads.js', async (original) => ({ ...await original<object>(), hostCopyUserDoc: async () => profile }))
  const { CONFIG_KIND, configFollower } = await import('../../../src/core/replication/kinds/config.js')
  const f = configFollower() as unknown as { sync(x: unknown): Promise<unknown>; put(x: unknown): Promise<unknown> }
  const kind = CONFIG_KIND as unknown as { key(r: unknown): string; hash(r: unknown): string }
  await f.sync({ entries: PRIMARY.map((r) => ({ k: kind.key(r), h: kind.hash(r) })), asOf: Date.now() })
  expect(await f.put({ rows: PRIMARY, last: true })).toMatchObject({ ok: true })
  const { getTask, getProjectMetadata } = await import('../../../src/core/task-manager.js')
  const task = await getTask(taskId) as unknown as { id: string; title: string }
  const meta = await getProjectMetadata('Dock')
  const { currentReplyLanguage } = await import('../../../src/core/sessions/reply-language-context.js')
  if (side === 'companion') {
    const { companionFreshStart } = await import('../../../src/core/leader/start-here.js')
    const start = await companionFreshStart({ host: HOST, cwd: CWD, task, meta })
    return { start: start as unknown as Record<string, unknown>, ownLanguage: currentReplyLanguage() }
  }
  const [{ getConfig }, { freshClaudeStart }, { readProjectLaunchDefaults }] = await Promise.all([
    import('../../../src/core/config-manager.js'), import('../../../src/core/sessions/fresh-claude-start.js'), import('../../../src/core/sessions/project-launch-defaults.js'),
  ])
  const start = await freshClaudeStart({ config: await getConfig(), host: HOST, cwd: CWD, task: task as never, defaults: readProjectLaunchDefaults(meta) })
  return { start: start as unknown as Record<string, unknown>, ownLanguage: currentReplyLanguage() }
}

let taskId = ''
beforeAll(async () => {
  fs.rmSync(constants.WALNUT_HOME, { recursive: true, force: true })
  fs.mkdirSync(CWD, { recursive: true })
  const claude = path.join(constants.WALNUT_HOME, 'claude')
  fs.mkdirSync(claude)
  // The engine's own settings on this machine choose the mode where the project names none.
  fs.writeFileSync(path.join(claude, 'settings.json'), JSON.stringify({ permissions: { defaultMode: 'acceptEdits' } }))
  process.env.CLAUDE_CONFIG_DIR = claude
  // The companion's own settings: another language, no such switches.
  fs.writeFileSync(path.join(constants.WALNUT_HOME, 'config.yaml'), 'version: 1\nuser:\n  name: Tester\nsession:\n  reply_language: German\nexperimental:\n  threads: false\n')
  vi.doMock('../../../src/constants.js', () => ({ ...constants, CLOUD_MODE: true }))
  const { addTask, setProjectMetadata } = await import('../../../src/core/task-manager.js')
  taskId = (await addTask({ title: 'Count the ropes', project: 'Dock', description: 'On the north dock' } as never)).task.id
  await setProjectMetadata('Dock', { default_host: HOST, default_cwd: CWD })
}, 60_000)

afterAll(() => {
  for (const k of KEYS) { if (before[k] === undefined) delete process.env[k]; else process.env[k] = before[k] }
  vi.doUnmock('../../../src/constants.js')
  fs.rmSync(constants.WALNUT_HOME, { recursive: true, force: true })
})

describe('the companion\'s start on its own machine', () => {
  it('equals the one a host\'s own server makes from the same copies, and leaves the companion its own settings', async () => {
    const host = await startOf('host')
    const companion = await startOf('companion')
    expect(host.start.context).toContain('Write dates as day, month, year')
    expect(host.start.context).toContain('French')
    expect(companion.start).toEqual(host.start)
    expect(companion.start).toMatchObject({ mode: 'accept', modeNamed: false })
    // Its own sessions' prompts read its own settings again.
    expect([host.ownLanguage, companion.ownLanguage]).toEqual(['French', 'German'])
  }, 60_000)
})
