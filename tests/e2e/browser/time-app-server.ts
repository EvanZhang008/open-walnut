/**
 * Fixture server for the walnut-time plugin App.
 *
 * Its own server, not the shared :3457 fixture, for one reason: the shared fixture
 * installs no plugins by design (a spec there asserts a stock install has zero app
 * entries), and this app only exists once a plugin is linked. So this file provisions
 * a throwaway data home, LINKS the example plugin into it exactly the way
 * `walnut-plugin link` does, seeds a dense day of time records plus three days of
 * outside activity, and starts the real server with Vite in front.
 *
 * Never :3456 and never the developer's data: OPEN_WALNUT_HOME, HOME and the daemon
 * dirs all point inside one temp directory that is removed on shutdown.
 *
 * Run: bun tests/e2e/browser/time-app-server.ts
 * Reads PW_TIME_APP_PORT; prints `TIME_APP_READY <json>` when it is serving.
 */

import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fixtureHome } from './fixture-home'

const port = Number(process.env.PW_TIME_APP_PORT ?? 3459)
// Its own home for real: Bun reads HOME only at startup (fixture-home.ts).
const tmpBase = await fixtureHome(path.join(os.tmpdir(), `walnut-time-app-${port}-${Date.now()}`))

// Set the data home BEFORE importing any server module: constants.ts resolves it at
// import time. `--_ephemeral-child` on argv is what stops the leaked-tmpdir guard
// from pulling it back to ~/.open-walnut, and nothing can inherit it.
process.env.OPEN_WALNUT_HOME = tmpBase
process.env.WALNUT_DAEMON_DIR = path.join(tmpBase, 'daemon')
process.env.WALNUT_STREAMS_DIR = path.join(tmpBase, 'daemon-streams')
process.env.WALNUT_DISABLE_SEARCH = '1'
process.env.WALNUT_DISABLE_BACKGROUND_AI = '1'
// Approvals ask, as before the switch (src/core/approvals/ask-me.ts): the specs check the cards.
process.env.WALNUT_APPROVALS_ASK ??= '1'
process.env.HOME = tmpBase
process.env.USERPROFILE = tmpBase
process.argv.push('--_ephemeral-child', '--_own-accounts')

const repoRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../../..')

/**
 * One realistic day: eighteen tasks in a first stretch, a real break, then a deep
 * stretch. Mixed scripts and long titles on purpose, because that is what broke the
 * first cut of these views.
 */
const DENSE_TASKS: Array<{
  title: string
  project: string
  focus?: boolean
  slices: Array<[offsetMin: number, seconds: number]>
}> = [
  { title: '重构会话时间轴渲染管线 timeline rendering pipeline refactor', project: 'Console', focus: true, slices: [[0, 1500], [30, 900]] },
  { title: 'Investigate flaky provider reconnect under load 排查重连抖动', project: 'Infra', focus: true, slices: [[6, 1200]] },
  { title: '写周报与季度目标对齐文档 quarterly planning writeup', project: 'Planning', focus: true, slices: [[26, 780]] },
  { title: 'Review pull request for the search indexing worker', project: 'Infra', slices: [[14, 420]] },
  { title: '修复移动端消息回执丢失的问题 mobile receipt loss', project: 'Mobile', slices: [[20, 300]] },
  { title: 'Pair on the daemon capability gate 与队友结对', project: 'Infra', slices: [[44, 260]] },
  { title: 'Triage inbox and reschedule blocked items 收件箱清理', project: '', slices: [[10, 150]] },
  { title: 'Answer questions in the release thread 回复发布讨论', project: 'Planning', slices: [[13, 200]] },
  { title: 'Check overnight cron output 检查夜间任务输出', project: 'Infra', slices: [[16, 190]] },
  { title: 'Update the onboarding checklist for new hosts', project: 'Console', slices: [[18, 175]] },
  { title: 'Skim the incident report from yesterday 事故回顾', project: 'Infra', slices: [[22, 165]] },
  { title: 'Reply to the design review comment 设计评审回复', project: 'Console', slices: [[24, 48]] },
  { title: 'Rename a project and fix its stale references', project: 'Console', slices: [[34, 44]] },
  { title: 'Look at the cache hit-rate panel 缓存命中率', project: 'Infra', slices: [[36, 40]] },
  { title: 'Bump a dependency and read its changelog', project: 'Console', slices: [[38, 36]] },
  { title: 'File a follow-up task for the parser edge case', project: 'Console', slices: [[40, 33]] },
  { title: 'Glance at the notification centre 通知中心', project: '', slices: [[42, 31]] },
  { title: 'Confirm the backup finished 确认备份完成', project: 'Infra', slices: [[46, 30]] },
  // After a 17-minute break: the second chapter of the day.
  { title: '深度调试守护进程重连 deep debugging session', project: 'Infra', focus: true, slices: [[66, 360], [74, 540]] },
]

const SPAN_MS = 160 * 60_000

function localDate(ms: number): string {
  const d = new Date(ms)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

/**
 * Where the seeded day sits. Two constraints collide: every record must land inside
 * ONE local day (blocks clip at midnight) and none may be in the future. Just after
 * local midnight neither holds, so fall back to yesterday afternoon and let the spec
 * step one day back.
 */
function seedAnchor(): { startMs: number; date: string } {
  const now = Date.now()
  const start = now - SPAN_MS
  if (localDate(start) === localDate(now)) return { startMs: start, date: localDate(now) }
  const midnight = new Date()
  midnight.setHours(0, 0, 0, 0)
  const yesterdayAfternoon = midnight.getTime() - 8 * 60 * 60_000
  return { startMs: yesterdayAfternoon, date: localDate(yesterdayAfternoon) }
}

const anchor = seedAnchor()
const now = new Date().toISOString()

await fs.rm(tmpBase, { recursive: true, force: true })
await fs.mkdir(path.join(tmpBase, 'tasks'), { recursive: true })
await fs.mkdir(path.join(tmpBase, 'plugins'), { recursive: true })
await fs.mkdir(path.join(tmpBase, 'time-tracking'), { recursive: true })

// No live model calls from a fixture: the main agent points at the repo's mock CLI.
const mockMainAgent = path.join(repoRoot, 'tests/providers/mock-main-agent.mjs')
await fs.writeFile(path.join(tmpBase, 'config.yaml'), JSON.stringify({
  version: 1,
  defaults: { priority: 'none', platform: 'local' },
  provider: { type: 'claude-code' },
  experimental: { focus_workspace: true },
  agent: {
    main_provider: 'time-app-cli',
    main_model: 'time-app-mock',
    triage: { debounce_minutes: 0 },
  },
  providers: { 'time-app-cli': { api: 'claude-cli', claude_cli_command: mockMainAgent } },
}, null, 2))

const taskIds = DENSE_TASKS.map((_, i) => `t-time-${String(i + 1).padStart(2, '0')}`)

/**
 * PW_TIME_APP_SLOTS=1 adds one task with three sessions and time spread over four
 * days (today, 3 days ago, 10 days ago, and one far past the 90-day hydrate window),
 * plus a fourth session and a second task with nothing recorded, for the Time facts in
 * the task details and the session menu and for the task page (time-task-slots.spec.ts).
 * Off by default, so the App spec's dense day keeps exactly its own tasks.
 */
const SLOTS = process.env.PW_TIME_APP_SLOTS === '1'
const SLOT_TASK = 't-time-slots'
const SLOT_SESSIONS = [
  { id: 'sess-time-slots-a', title: 'Rename the time grid \u91cd\u547d\u540d' },
  { id: 'sess-time-slots-b', title: 'Review the day-by-day list and the session chip in a narrow column, a title long enough to truncate' },
  // Untitled: the page names it by the last day it ran, never by its id.
  { id: 'sess-time-slots-c', title: undefined },
  // Nothing recorded: its menu carries no Time fact at all.
  { id: 'sess-time-slots-d', title: 'A fresh session with nothing recorded yet' },
] as const
// A task with nothing recorded: its details carry no Time fact at all.
const EMPTY_TASK = 't-time-none'
const emptyTask = {
  id: EMPTY_TASK,
  title: 'Time empty fixture task',
  status: 'todo',
  phase: 'TODO',
  priority: 'none',
  project: 'Console',
  source: 'local',
  pinned: true,
  focus_tier: 'focus',
  pin_order: -2,
  created_at: now,
}
/**
 * PW_TIME_APP_DETAIL=1 (with SLOTS) gives the slot task the rest of a busy task's details,
 * for the task details popup (task-detail-popup.spec.ts): a parent, three subtasks (one
 * done), a priority, tags, both dates, and a long Markdown description and note.
 */
const DETAIL = SLOTS && process.env.PW_TIME_APP_DETAIL === '1'
const PARENT_TASK = 't-time-parent'
const inDays = (days: number) => localDate(Date.now() + days * 86_400_000)
const detailFields = DETAIL ? {
  priority: 'immediate',
  tags: ['area:console', 'review'],
  start_date: inDays(0),
  due_date: inDays(3),
  parent_task_id: PARENT_TASK,
  description: [
    '## What this is',
    'Show how long a task took, **you** and the **agent** apart, where the task is: its details and each session\'s menu.',
    '',
    '- Total, today and the last 7 days in the hover text',
    '- A click opens the day by day page',
    '- Never summed: the two clocks run at the same time',
    '',
    'Names stay names: \u91cd\u547d\u540d \u2014 a session is its title, never its id.',
  ].join('\n'),
  note: [
    '## Status',
    'The facts moved out of the header row; the menu row can pin one back, off by default.',
    '',
    '### Next',
    '1. Redesign the details popup',
    '2. Check it in the Mac app (WebKit)',
    '',
    '`/apps/walnut-time~main/task/<id>` is the page a click opens. ' + 'A long line that wraps, so the reading width shows. '.repeat(4),
  ].join('\n'),
} : {}
const detailTasks = DETAIL ? [
  { id: PARENT_TASK, title: 'Time tracking epic', status: 'in_progress', phase: 'IN_PROGRESS', priority: 'none', project: 'Console', source: 'local', created_at: now, updated_at: now },
  ...['Collect the agent clock from turn ends', 'Draw the day by day page', 'Retire the header chip'].map((title, i) => ({
    id: `t-time-sub-${i + 1}`,
    title,
    status: i === 0 ? 'done' : 'todo',
    phase: i === 0 ? 'COMPLETE' : i === 1 ? 'IN_PROGRESS' : 'TODO',
    priority: 'none',
    project: 'Console',
    source: 'local',
    parent_task_id: SLOT_TASK,
    created_at: now,
    updated_at: now,
    ...(i === 0 ? { completed_at: now } : {}),
  })),
] : []
const slotTask = {
  id: SLOT_TASK,
  title: 'Time slots fixture task',
  status: 'in_progress',
  phase: 'IN_PROGRESS',
  priority: 'none',
  project: 'Console',
  source: 'local',
  pinned: true,
  focus_tier: 'focus',
  pin_order: -1,
  session_ids: SLOT_SESSIONS.map((s) => s.id),
  active_session_ids: [],
  session_id: SLOT_SESSIONS[0].id,
  session_status: { process_status: 'stopped', mode: 'bypass' },
  created_at: now,
  updated_at: now,
  description: '',
  summary: '',
  note: '',
  subtasks: [],
  ...detailFields,
}

await fs.writeFile(path.join(tmpBase, 'tasks', 'tasks.json'), JSON.stringify({
  version: 1,
  tasks: [...(SLOTS ? [slotTask, emptyTask] : []), ...detailTasks, ...DENSE_TASKS.map((spec, i) => ({
    id: taskIds[i],
    title: spec.title,
    status: 'in_progress',
    phase: 'IN_PROGRESS',
    priority: 'none',
    project: spec.project,
    source: 'local',
    ...(spec.focus ? { pinned: true, focus_tier: 'focus', pin_order: i } : {}),
    session_ids: [],
    active_session_ids: [],
    created_at: now,
    updated_at: now,
    description: '',
    summary: '',
    note: '',
    subtasks: [],
  }))],
}, null, 2))

/**
 * The day's records, written straight to the store's own day file. The heartbeat
 * route would clamp a long window to ten minutes; a fixture wants the real shape of
 * a 25-minute stretch, and `hydrate()` reads this file at boot either way.
 */
const records: Array<Record<string, unknown>> = []
DENSE_TASKS.forEach((spec, i) => {
  for (const [offsetMin, seconds] of spec.slices) {
    records.push({
      date: anchor.date,
      // Bursts collide across tasks on purpose: the serial fold has to RESOLVE that
      // rather than draw two things at once.
      ts: new Date(anchor.startMs + offsetMin * 60_000 + (i % 3) * 20_000).toISOString(),
      durationMs: seconds * 1000,
      kind: i % 4 === 0 ? 'session' : i % 4 === 1 ? 'triage' : 'chat',
      taskId: taskIds[i],
    })
  }
})
// A late run of touches UNDER the 30s draw floor, one per task so none of them merges
// into anything: what a real day is mostly made of, and what the "not drawn" note has
// to account for.
for (let i = 0; i < 10; i += 1) {
  records.push({
    date: anchor.date,
    ts: new Date(anchor.startMs + (84 + i) * 60_000).toISOString(),
    durationMs: 22_000,
    kind: 'chat',
    taskId: taskIds[i + 2],
  })
}
// One long agent run, so the swimlanes' agent row has hatched bars to draw.
records.push({
  date: anchor.date,
  ts: new Date(anchor.startMs + 5 * 60_000).toISOString(),
  durationMs: 55 * 60_000,
  kind: 'agent',
  taskId: taskIds[0],
  sessionId: 'sess-time-app-fixture',
})
// Phone time on the anchor day: two iOS-sourced windows on an existing task, so the
// Overview's "iPhone" subline has a number to show (and only on the unfiltered view).
records.push(
  {
    date: anchor.date,
    ts: new Date(anchor.startMs + 100 * 60_000).toISOString(),
    durationMs: 4 * 60_000,
    kind: 'session',
    taskId: taskIds[1],
    sessionId: 'sess-time-app-fixture-ios',
    source: 'ios',
  },
  {
    date: anchor.date,
    ts: new Date(anchor.startMs + 110 * 60_000).toISOString(),
    durationMs: 2 * 60_000,
    kind: 'chat',
    source: 'ios',
  },
)
// A previous day, so the 7-day trend has more than one bar.
const previous = localDate(anchor.startMs - 24 * 60 * 60_000)
for (let i = 0; i < 4; i += 1) {
  records.push({
    date: previous,
    ts: new Date(anchor.startMs - 24 * 60 * 60_000 + (60 + i * 25) * 60_000).toISOString(),
    durationMs: (12 + i * 6) * 60_000,
    kind: 'session',
    taskId: taskIds[i],
  })
}

// The slot task's days. Minutes per (day offset, kind, session); see time-task-slots.spec.ts
// for the totals they add up to.
const slotToday = localDate(Date.now())
if (SLOTS) {
  const [a, b, c] = SLOT_SESSIONS.map((s) => s.id)
  const SLOT_TIME: Array<[dayOffset: number, kind: string, sessionId: string | undefined, minutes: number]> = [
    [0, 'session', a, 20], [0, 'agent', a, 62], [0, 'session', b, 5], [0, 'agent', b, 10], [0, 'triage', undefined, 4],
    [-3, 'session', a, 30], [-3, 'agent', a, 120],
    [-10, 'session', b, 15], [-10, 'agent', c, 7],
    [-200, 'triage', undefined, 20],
  ]
  for (const [offset, kind, sessionId, minutes] of SLOT_TIME) {
    const date = shiftDay(slotToday, offset)
    records.push({
      date,
      ts: offset === 0 ? new Date(Date.now() - 60_000).toISOString() : new Date(`${date}T12:00:00`).toISOString(),
      durationMs: minutes * 60_000,
      kind,
      taskId: SLOT_TASK,
      ...(sessionId ? { sessionId } : {}),
    })
  }

  // The three sessions, stopped, each with a short transcript so its column reads
  // like a real one rather than an empty panel.
  const sessionCwd = path.join(tmpBase, 'project')
  await fs.mkdir(sessionCwd, { recursive: true })
  const jsonlDir = path.join(tmpBase, '.claude', 'projects', sessionCwd.replace(/[^a-zA-Z0-9]/g, '-'))
  await fs.mkdir(jsonlDir, { recursive: true })
  const startedAt = Date.now() - 2 * 60 * 60_000
  await fs.writeFile(path.join(tmpBase, 'sessions.json'), JSON.stringify({
    version: 2,
    sessions: SLOT_SESSIONS.map((s, i) => ({
      claudeSessionId: s.id,
      taskId: SLOT_TASK,
      project: 'Console',
      process_status: 'stopped',
      mode: 'bypass',
      last_status_change: new Date(startedAt + i * 60_000).toISOString(),
      startedAt: new Date(startedAt + i * 60_000).toISOString(),
      lastActiveAt: new Date(startedAt + (i + 1) * 10 * 60_000).toISOString(),
      messageCount: 24,
      cwd: sessionCwd,
      ...(s.title ? { title: s.title } : {}),
    })),
  }, null, 2))
  for (const s of SLOT_SESSIONS) {
    await fs.writeFile(
      path.join(jsonlDir, `${s.id}.jsonl`),
      Array.from({ length: 12 }, (_, i) => [
        JSON.stringify({
          type: 'user',
          sessionId: s.id,
          timestamp: new Date(startedAt + i * 60_000).toISOString(),
          message: { role: 'user', content: `slots question ${i + 1}` },
        }),
        JSON.stringify({
          type: 'assistant',
          sessionId: s.id,
          timestamp: new Date(startedAt + i * 60_000 + 30_000).toISOString(),
          message: { role: 'assistant', content: [{ type: 'text', text: `slots answer ${i + 1}: enough rows that the chat scrolls under the header.` }] },
        }),
      ]).flat().concat('').join('\n'),
    )
  }
}

const byDate = new Map<string, string[]>()
for (const record of records) {
  const date = String(record.date)
  const lines = byDate.get(date) ?? []
  lines.push(JSON.stringify(record))
  byDate.set(date, lines)
}
for (const [date, lines] of byDate) {
  await fs.writeFile(path.join(tmpBase, 'time-tracking', `${date}.jsonl`), `${lines.join('\n')}\n`)
}

// ── Outside activity (the Apps tab) ──
// A different store with a different shape: time-tracking/outside/<date>.jsonl, one
// bucket per (app, host). Seeded on disk for the same reason the lanes above are —
// the collector that normally writes these is a macOS helper, and a browser test must
// never spawn (or compile) it.

/** Noon-anchored, so a DST transition cannot move a seeded day. */
function shiftDay(date: string, deltaDays: number): string {
  const [y, m, d] = date.split('-').map((part) => parseInt(part, 10))
  const at = new Date(y ?? 1970, (m ?? 1) - 1, d ?? 1, 12, 0, 0, 0)
  at.setDate(at.getDate() + deltaDays)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`
}

/** The Walnut desktop shell (core/time-tracking/outside-view.ts owns this id). */
const WALNUT_DESKTOP_BUNDLE_ID = 'com.local.walnut-desktop'
const outsideEmptyDate = shiftDay(anchor.date, -1)
const outsideHintDate = shiftDay(anchor.date, -2)

/**
 * A realistic mix: a browser that spent part of its day ON Walnut (localhost, which
 * the fold counts as inside), a Walnut desktop bucket, chat, a terminal, and a second
 * browser that carried no host at all. Ten hosts on purpose, so the row has to fold
 * its tail behind the "+N more" expander.
 */
const OUTSIDE_BUCKETS: Array<{ app: string; bundleId: string; host?: string; minutes: number }> = [
  { app: 'Google Chrome', bundleId: 'com.google.Chrome', host: 'github.com', minutes: 25 },
  { app: 'Google Chrome', bundleId: 'com.google.Chrome', host: 'news.ycombinator.com', minutes: 15 },
  { app: 'Google Chrome', bundleId: 'com.google.Chrome', host: 'localhost', minutes: 12 },
  { app: 'Google Chrome', bundleId: 'com.google.Chrome', host: 'docs.python.org', minutes: 6 },
  { app: 'Google Chrome', bundleId: 'com.google.Chrome', host: 'developer.mozilla.org', minutes: 5 },
  { app: 'Google Chrome', bundleId: 'com.google.Chrome', host: 'en.wikipedia.org', minutes: 4 },
  { app: 'Google Chrome', bundleId: 'com.google.Chrome', host: 'stackoverflow.com', minutes: 3 },
  { app: 'Google Chrome', bundleId: 'com.google.Chrome', host: 'www.npmjs.com', minutes: 2 },
  { app: 'Google Chrome', bundleId: 'com.google.Chrome', host: 'crates.io', minutes: 1.5 },
  { app: 'Google Chrome', bundleId: 'com.google.Chrome', host: 'pkg.go.dev', minutes: 1 },
  { app: 'Walnut', bundleId: WALNUT_DESKTOP_BUNDLE_ID, minutes: 41 },
  { app: 'Slack', bundleId: 'com.tinyspeck.slackmacgap', minutes: 18 },
  { app: 'Terminal', bundleId: 'com.apple.Terminal', minutes: 11 },
  // A browser bucket with no host: one row, no sites, and it must NOT trigger the
  // Automation hint, because another browser DID report hosts today.
  { app: 'Safari', bundleId: 'com.apple.Safari', minutes: 6 },
  // Enough NON-Walnut apps (8) that the swimlanes' screen rows overflow their own
  // six-row cap: the timeline's "其他 N 个 app" fold needs a tail to fold.
  { app: 'Xcode', bundleId: 'com.apple.dt.Xcode', minutes: 9 },
  { app: 'Preview', bundleId: 'com.apple.Preview', minutes: 4 },
  { app: 'Notes', bundleId: 'com.apple.Notes', minutes: 2 },
  { app: 'Music', bundleId: 'com.apple.Music', minutes: 1 },
]

/** Two days back: a browser was used and nothing came back — the missing grant. */
const OUTSIDE_HINT_BUCKETS: Array<{ app: string; bundleId: string; minutes: number }> = [
  { app: 'Google Chrome', bundleId: 'com.google.Chrome', minutes: 22 },
  { app: 'Terminal', bundleId: 'com.apple.Terminal', minutes: 9 },
]

const outsideDir = path.join(tmpBase, 'time-tracking', 'outside')
await fs.mkdir(outsideDir, { recursive: true })

function outsideLine(date: string, index: number, bucket: { app: string; bundleId: string; host?: string; minutes: number }): string {
  return JSON.stringify({
    date,
    // LOCAL morning (a bare `${date}T..` parses as local time): the timeline fold
    // treats a ts outside the local day as unplaced, so a UTC-stamped seed would
    // draw no lane bars at all in a timezone east of UTC.
    ts: new Date(new Date(`${date}T00:00:00`).getTime() + (9 * 60 + (index % 60) * 3) * 60_000).toISOString(),
    durationMs: Math.round(bucket.minutes * 60_000),
    app: bucket.app,
    bundleId: bucket.bundleId,
    ...(bucket.host ? { host: bucket.host } : {}),
  })
}

await fs.writeFile(
  path.join(outsideDir, `${anchor.date}.jsonl`),
  `${OUTSIDE_BUCKETS.map((b, i) => outsideLine(anchor.date, i, b)).join('\n')}\n`,
)
await fs.writeFile(
  path.join(outsideDir, `${outsideHintDate}.jsonl`),
  `${OUTSIDE_HINT_BUCKETS.map((b, i) => outsideLine(outsideHintDate, i, b)).join('\n')}\n`,
)
// outsideEmptyDate gets NO file: the tab has to say so rather than draw nothing.

// Install the plugin the documented author way: a symlink in the data home's
// plugins/ directory, which is exactly what `walnut-plugin link` writes.
const pluginSource = path.join(repoRoot, 'examples/plugins/walnut-time')
await fs.access(path.join(pluginSource, 'dist', 'web.mjs'))
await fs.symlink(pluginSource, path.join(tmpBase, 'plugins', 'walnut-time'), 'dir')

const { startServer, stopServer } = await import('../../../src/web/server.js')
const apiServer = await startServer({ port: 0, dev: true })

/**
 * Outside sampling is enabled AFTER the server booted, deliberately.
 *
 * The setting is what the Apps tab reads, but boot ALSO calls startOutsideCollector(),
 * which on macOS compiles a Swift helper with `xcrun swiftc` and then spawns a process
 * that watches the real screen. A browser test must do neither. (helper-build.ts now
 * refuses every native helper on an ephemeral server anyway; this ordering is what gives
 * the tab its exact state.) Writing the setting once nothing is left to read it gives the
 * tab `enabled: true, running: false` — a state the tab has its own line for, and the one
 * this fixture wants.
 */
const { updateConfig } = await import('../../../src/core/config-manager.js')
await updateConfig({ time: { outside: { enabled: true } } })
const apiAddress = apiServer.address()
if (!apiAddress || typeof apiAddress === 'string') throw new Error('Time App fixture did not bind a TCP port')
const apiTarget = `http://127.0.0.1:${apiAddress.port}`

const { createServer: createViteServer } = await import('vite')
// The server trusts a page without a credential only when its Origin is the server's
// own, so the proxy restates its own pages' origin as the API target. Without it the
// proxy keeps web/vite.config.ts's rewrite (to :3456), and the server refuses the live
// event socket and every write the page makes.
const { restateOwnOrigin } = await import('../../../web/dev-proxy-origin.js')
const viteServer = await createViteServer({
  root: path.join(repoRoot, 'web'),
  // Its own dependency cache, as test-server.ts: a shared one is re-optimized under it.
  cacheDir: path.join(tmpBase, 'vite-cache'),
  server: {
    host: '127.0.0.1',
    port,
    strictPort: true,
    proxy: {
      '/api': { target: apiTarget, changeOrigin: true, configure: (proxy) => restateOwnOrigin(proxy, apiTarget) },
      '/ws': { target: apiTarget.replace(/^http/, 'ws'), ws: true, configure: (proxy) => restateOwnOrigin(proxy, apiTarget) },
    },
  },
  logLevel: 'warn',
})
await viteServer.listen()

/**
 * A turn's end, on request (slots mode): the spec writes `end-turn.json` into the data
 * home, and the fixture emits the session:result a finished CLI turn emits. That one
 * event is what banks agent time (agent-time.ts) AND what the server forwards to the
 * browser, so the spec sees the whole chain the slots refresh on, with no CLI.
 */
if (SLOTS) {
  const { bus, EventNames } = await import('../../../src/core/event-bus.js')
  const request = path.join(tmpBase, 'end-turn.json')
  setInterval(() => {
    void fs.readFile(request, 'utf8').then(async (text) => {
      await fs.rm(request, { force: true })
      const turn = JSON.parse(text) as { sessionId: string; taskId: string; turnGen: number; duration: number }
      bus.emit(EventNames.SESSION_RESULT, { ...turn, result: 'Done.', isError: false },
        ['main-ai', 'session-runner'], { source: 'session-runner' })
    }, () => { /* no request */ })
  }, 200).unref()
}

const fixture = {
  port,
  home: tmpBase,
  date: anchor.date,
  taskIds,
  previousDate: previous,
  outsideEmptyDate,
  outsideHintDate,
  ...(SLOTS ? { slots: { taskId: SLOT_TASK, emptyTaskId: EMPTY_TASK, sessionIds: SLOT_SESSIONS.map((s) => s.id), today: slotToday } } : {}),
}
await fs.writeFile(path.join(tmpBase, 'fixture.json'), JSON.stringify(fixture, null, 2))
console.log(`TIME_APP_READY ${JSON.stringify(fixture)}`)

const shutdown = async () => {
  await viteServer.close().catch(() => {})
  await stopServer()
  try {
    const { localDaemon } = await import('../../../src/providers/local-daemon.js')
    await localDaemon.stopIfIsolated()
  } catch { /* best effort */ }
  await fs.rm(tmpBase, { recursive: true, force: true }).catch(() => {})
  process.exit(0)
}
process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)
