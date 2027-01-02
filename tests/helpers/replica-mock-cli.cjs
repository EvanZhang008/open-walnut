/**
 * The `claude` of tests/helpers/replica-cluster.ts: a long-running stream-json
 * CLI, the shape of the real one (one process across turns, reading user lines
 * from stdin between them). Each user line is one turn: the CLI says it runs,
 * prints its init, thinks for MOCK_THINK_MS (default 300 ms, so the person's words
 * land before the reply, as with a real model), answers "echo: <the person's words>"
 * and says it is idle. A line that lands while a turn runs waits for it (the real
 * CLI queues). Started with no line it prints nothing, no init either: Claude Code
 * prints its init with each line it takes, never at boot (real CLI 2.1.322,
 * 2026-11-29). Printed at boot, Walnut's turn fold read every session started with
 * no message (a moved org node) as mid-turn for good, so its next move waited for a
 * turn's end that never came (the leader-switch rehearsal's second tier).
 *
 * The person's words: what Walnut wraps around them (its `[Name] ... [/Name]`
 * banners, the rich output reminder, the reference card, thread lines) is peeled
 * off, as tests/providers/mock-claude.mjs does, so a reply reads like a model's.
 *
 * Each turn is filed in the CLI's own transcript (`<config>/projects/<cwd>/<sid>.jsonl`,
 * a parentUuid chain, the user line under the uuid Walnut gave it), where Walnut's
 * history reads it.
 *
 * "please run <command>" asks for the Bash tool first: a can_use_tool control
 * request on stdout, as the real CLI makes in default mode; the turn answers
 * "echo: ran <command>" (allowed) or "echo: did not run <command>" once the
 * matching control_response arrives on stdin. "please ask <question>" asks the
 * person with AskUserQuestion (which the daemon never answers by itself, in any
 * mode): "echo: answered <their answer>" once the answer comes, else "echo: not answered".
 * "please hold until <absolute path>" keeps the turn running until that file exists (a
 * test reads the running turn, then releases it): "echo: released <path>"; a gate written `~/<rel>` is that path
 * under this CLI's HOME (a turn that may go on on another machine, each with its own HOME); "...writing <rel>" also appends a line
 * to <rel> under its cwd every 200 ms (or "...every <n> ms") while held (a tool at work in its folder). An interrupt
 * control request (Walnut's Stop) ends such a held turn at once: "echo: interrupted"; "... aborted when stopped" has
 * that result say how it ended, as the real CLI's does (an error result whose terminal_reason is aborted_streaming).
 * "...then exec <script> into <file>" runs the script as this CLI's child once released (a
 * `walnut` call made inside the session) and writes its exit code and output to the file.
 * "please stream <n> lines at <r> per second" writes a busy turn's output (streamLines, for
 * scripts/bench-host-judged-sessions.mts): "echo: streamed <what it wrote, by kind>". "...then hold
 * until <path>" holds the turn after that output, as above: "echo: streamed <...> then released".
 *
 * `--version` prints MOCK_CLI_VERSION (default 2.1.322, the version a move's second tier is checked on).
 * `--resume <id> --fork-session --session-id <new>` starts <new>'s transcript as a copy of <id>'s from the same folder,
 * as the real CLI does: it ends with "No conversation found" at once when there is none, and writes <new>'s file only
 * with its first user line (an idle fork that ends before one leaves no transcript: real CLI 2.1.322, 2026-11-29).
 * `--resume <id> --resume-session-at <uuid>` loads the conversation up to that row (a rewind): the next turn is filed
 * under it, a second branch of the same transcript; with `--fork-session` the copy holds the rows up to it.
 *
 * "please leave <n> turns elsewhere after <path>" answers "echo: left"; then, once <path> exists, n made-up
 * turns ("elsewhere ask 1", "elsewhere reply 1.") join the transcript with nothing said on this CLI's
 * output, as when a person runs the session in a terminal of their own. "<path>.written" says they are in.
 *
 * "please recall" says what this CLI has of its conversation, the turns it was started with (its fork's
 * copy) and those it ran since: "echo: recalled <the start of each earlier reply, as JSON, oldest first>".
 *
 * "please plan <text>" answers "echo: planned" with an ExitPlanMode call whose plan is "# Plan" and
 * the text, as a plan turn files it in the transcript.
 *
 * The folder's durable crons, emulated: the real CLI runs the scheduled tasks of the folder it was
 * started in (`<cwd>/.claude/scheduled_tasks.json`, CronCreate durable). This mock keeps no schedule:
 * every MOCK_CRON_TICK_MS (default 2000 ms) of the wall clock starts one occurrence of each entry,
 * which a CLI running at that moment fires once (one that starts later fires from the next one on:
 * no catch-up), reading the file again at every tick (a file set aside fires nothing more). A fire
 * runs no turn: it is one line in `$HOME/mock-cron-fires.log` ({at, slot, id, sid, pid, cwd}), so a
 * rehearsal can tell on which machine each occurrence ran, and whether one ran twice.
 *
 * A mode change (`set_permission_mode`) is answered as the real CLI answers it (2.1.170 on): the
 * answer echoes the new mode, and every init after it names that mode. Until one is set the init
 * says `default`, whatever mode the CLI was started in. Answered with no mode, Walnut reads the
 * change as one this CLI did not take and puts the session's record back to the mode it runs in.
 *
 * Copied into the cluster's own bin dir, so its command line names that dir.
 */
'use strict'
const crypto = require('crypto')
const fs = require('fs')
const os = require('os')
const path = require('path')
// A gate path as written in the message: absolute, or `~/<rel>` under this CLI's HOME.
const gateAt = (p) => (p.startsWith('~/') ? path.join(os.homedir(), p.slice(2)) : p)

const argv = process.argv.slice(2)
// The version an engine probe reads: the one the move's second tier is checked on, unless a test names another.
if (argv.includes('--version')) { process.stdout.write(`${process.env.MOCK_CLI_VERSION || '2.1.322'} (Claude Code)\n`); process.exit(0) }
const flag = (f) => { const i = argv.indexOf(f); return i >= 0 ? argv[i + 1] : null }
const sid = flag('--session-id') || flag('--resume') || crypto.randomUUID()
const THINK_MS = Math.max(0, Number(process.env.MOCK_THINK_MS || 300))
// The mode the last mode change set (see the header); each turn's init names it.
let permissionMode = 'default'
const out = (o) => process.stdout.write(JSON.stringify(Object.assign({}, o, { session_id: sid })) + '\n')
// One line per run, start and end, in the run's own HOME (a cluster's throwaway home): what a
// kept cluster (cluster-keep.ts) shows of each CLI the host started.
const runLog = (what) => { try { fs.appendFileSync(path.join(os.homedir(), 'mock-cli-runs.log'), JSON.stringify({ at: new Date().toISOString(), pid: process.pid, sid, what, ...(what === 'start' ? { argv: argv.filter((a) => !a.startsWith('{')).slice(0, 80), cwd: process.cwd() } : {}) }) + '\n') } catch { /* no home */ } }
runLog('start')
process.on('exit', (code) => runLog(`exit ${code}`))

const configDir = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude')
const transcript = path.join(configDir, 'projects', process.cwd().replace(/[^a-zA-Z0-9]/g, '-'), `${sid}.jsonl`)
// `--resume <id> --fork-session --session-id <new>`: the new transcript starts as a copy of <id>'s from this folder's
// own place, under the new id, as the real CLI does; with no such transcript it ends as the real one does. The copy is
// written with the first user line (forkPending), never at an idle start.
let forkPending = null
if (argv.includes('--fork-session') && flag('--resume') && !fs.existsSync(transcript)) {
  const from = path.join(path.dirname(transcript), `${flag('--resume')}.jsonl`)
  try { forkPending = fs.readFileSync(from, 'utf8').split('\n').filter(Boolean) } catch {
    process.stderr.write(`No conversation found with session ID: ${flag('--resume')}\n`)
    process.exit(1)
  }
}
let parent = null
// What "please recall" says: the start of each earlier reply, oldest first.
const known = []
const learn = (reply) => { if (reply.startsWith('echo: ') && !reply.startsWith('echo: recalled')) known.push(reply.slice(6, 30)) }
const learnRows = (lines) => { for (const l of lines) { try { const r = JSON.parse(l); if (r.type === 'assistant') for (const b of r.message.content) if (b.type === 'text') learn(b.text) } catch { /* not a reply */ } } }
const lastUuid = (lines) => { try { return JSON.parse(lines[lines.length - 1]).uuid || null } catch { return null } }
try {
  const own = fs.readFileSync(transcript, 'utf8').trim().split('\n')
  parent = lastUuid(own)
  // Started again under its own id: it has the turns it ran before.
  if (!forkPending && flag('--resume') && !flag('--resume-session-at')) learnRows(own)
} catch { /* a new session */ }
// `--resume <id> --resume-session-at <uuid>` (a rewind): the conversation is loaded up to that row, as the real CLI
// loads it. A copy (`--fork-session`) holds the rows up to it; the same session keeps its file whole and files its
// next turn under that row, a second branch of the same transcript.
const resumeAt = flag('--resume') ? flag('--resume-session-at') : null
if (forkPending && resumeAt) {
  const at = forkPending.findIndex((l) => { try { return JSON.parse(l).uuid === resumeAt } catch { return false } })
  if (at >= 0) forkPending = forkPending.slice(0, at + 1)
}
if (forkPending) { parent = lastUuid(forkPending); learnRows(forkPending) }
else if (resumeAt) parent = resumeAt
function writeFork() {
  if (!forkPending) return
  fs.mkdirSync(path.dirname(transcript), { recursive: true })
  fs.writeFileSync(transcript, forkPending.map((l) => { try { return JSON.stringify(Object.assign(JSON.parse(l), { sessionId: sid })) } catch { return l } }).join('\n') + '\n')
  forkPending = null
}
function file(row) {
  try {
    fs.mkdirSync(path.dirname(transcript), { recursive: true })
    const shared = { sessionId: sid, cwd: process.cwd(), timestamp: new Date().toISOString(), isSidechain: false }
    fs.appendFileSync(transcript, JSON.stringify(Object.assign(shared, row)) + '\n')
  } catch { /* the reply still streams */ }
}

/** Walnut's machine banners (`[Name]\n...\n[/Name]`) at the start of a send. */
function stripBanners(text) {
  let body = text
  for (;;) {
    const m = body.match(/^\s*\[([^\]\n]+)\]\n[\s\S]*?\n\[\/\1\]\s*/)
    if (!m) break
    body = body.slice(m[0].length)
  }
  return body
}
/** The rest Walnut wraps around the words: the message hints, the reference card, thread lines. */
function stripInputDecorations(text) {
  const lines = text
    .replace(/<system-reminder>\s*Walnut \([^)]*\):[\s\S]*?<\/system-reminder>\s*/g, '')
    .split('\n')
  const kept = []
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].trim()
    if (t === '---walnut-refs---') {
      while (i < lines.length && lines[i].trim() !== '---/walnut-refs---') i++
      continue
    }
    if (t.startsWith('[Rich output mode')) continue
    if (/^\(Back to (the main conversation|the earlier (thread|question) about)/.test(t)) continue
    kept.push(lines[i])
  }
  const body = kept.join('\n').trim()
  return body === '' ? text.trim() : body
}

// Keep the actual launch context for fixture acceptance, regardless of whether
// the trusted template passed it inline or by file. This mock never runs outside
// the cluster's private HOME and PATH.
const contextFile = flag('--append-system-prompt-file')
const context = flag('--append-system-prompt') || (contextFile ? fs.readFileSync(contextFile, 'utf8') : '')
const launchDir = path.join(configDir, 'fixture-launches')
fs.mkdirSync(launchDir, { recursive: true, mode: 0o700 })
fs.writeFileSync(path.join(launchDir, `${sid}.json`), JSON.stringify({ context, cwd: process.cwd() }), { mode: 0o600 })

const queue = []
let busy = false
/** Turns ended so far: the result's cost is cumulative, as the real CLI's is (an unchanged cost reads as a stale result). */
let turnsDone = 0
function runNext() {
  if (busy || queue.length === 0) return
  busy = true
  const msg = queue.shift()
  /** This turn ends as a stopped one does in the real CLI (see "aborted when stopped" above). */
  let aborted = false
  const c = msg.message && msg.message.content
  const raw = typeof c === 'string' ? c : Array.isArray(c) ? c.map((b) => (b && b.type === 'text' ? b.text : '')).join('') : ''
  const words = stripInputDecorations(stripBanners(raw))
  const userUuid = typeof msg.uuid === 'string' && msg.uuid ? msg.uuid : crypto.randomUUID()
  if (msg.uuid) out({ type: 'command_lifecycle', command_uuid: msg.uuid, state: 'started' })
  out({ type: 'system', subtype: 'session_state_changed', state: 'running' })
  // Each turn's init, after it says it runs, as the real CLI prints them (never at boot).
  out({ type: 'system', subtype: 'init', cwd: process.cwd(), model: 'mock-model', tools: [], mcp_servers: [], permissionMode })
  file({ type: 'user', uuid: userUuid, parentUuid: parent, message: { role: 'user', content: raw } })
  parent = userUuid
  // "please run <command>": the turn asks for the Bash tool first (a can_use_tool prompt,
  // as the real CLI does in default mode) and answers once the prompt is answered.
  const ask = /^please run (.+)$/i.exec(words.trim())
  if (ask) {
    const requestId = `req-${crypto.randomBytes(6).toString('hex')}`
    out({ type: 'control_request', request_id: requestId, request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: ask[1] } } })
    waiting.set(requestId, (r) => finish(r.behavior === 'allow' ? `echo: ran ${ask[1]}` : `echo: did not run ${ask[1]}`))
    return
  }
  const question = /^please ask (.+)$/i.exec(words.trim())
  if (question) {
    const q = question[1]
    const requestId = `req-${crypto.randomBytes(6).toString('hex')}`
    out({ type: 'control_request', request_id: requestId, request: { subtype: 'can_use_tool', tool_name: 'AskUserQuestion', input: { questions: [{ question: q, header: 'Ask', multiSelect: false, options: [{ label: 'Friday', description: 'After the drill' }, { label: 'Monday', description: 'Next week' }] }] } } })
    waiting.set(requestId, (r) => {
      const answers = r.behavior === 'allow' && r.updatedInput && r.updatedInput.answers
      finish(answers && typeof answers[q] === 'string' ? `echo: answered ${answers[q]}` : 'echo: not answered')
    })
    return
  }
  const holdUntil = (gatePath, reply) => {
    const gate = setInterval(() => {
      if (!fs.existsSync(gateAt(gatePath))) return
      clearInterval(gate)
      stopHeld = null
      finish(reply)
    }, 50)
    stopHeld = () => { clearInterval(gate); stopHeld = null; finish('echo: interrupted') }
  }
  // "please stream <n> lines at <r> per second then hold until <path>": a busy turn's output, then held.
  const streamHold = /please stream (\d+) lines at (\d+) per second then hold until (~?\/\S+)/i.exec(words)
  if (streamHold) {
    streamLines(Number(streamHold[1]), Number(streamHold[2]), (n) => holdUntil(streamHold[3], `echo: streamed ${JSON.stringify(n)} then released`))
    return
  }
  // "please hold until <path> then exec <script> into <file>": held as below, then `/bin/sh <script>` runs as
  // this CLI's child with its env (a model's Bash tool running `walnut ...` inside the session), and
  // {code, stdout, stderr, ms} goes to <file> (written aside, then renamed): "echo: executed <file>".
  const holdExec = /please hold until (~?\/\S+) then exec (\/\S+) into (\/\S+)/i.exec(words)
  if (holdExec) {
    const [, gatePath, script, into] = holdExec
    const gate = setInterval(() => {
      if (!fs.existsSync(gateAt(gatePath))) return
      clearInterval(gate)
      stopHeld = null
      const t0 = Date.now()
      require('child_process').execFile('/bin/sh', [script], { env: process.env, timeout: 300_000 }, (err, stdout, stderr) => {
        const code = err ? (typeof err.code === 'number' ? err.code : -1) : 0
        fs.writeFileSync(`${into}.tmp`, JSON.stringify({ code, stdout: String(stdout), stderr: String(stderr), ms: Date.now() - t0 }))
        fs.renameSync(`${into}.tmp`, into)
        finish(`echo: executed ${into}`)
      })
    }, 50)
    stopHeld = () => { clearInterval(gate); stopHeld = null; finish('echo: interrupted') }
    return
  }
  // "please hold until <path> writing <rel>": held as below while it appends a line to <rel> under its cwd every
  // 200 ms (a tool at work in its folder), until released or interrupted: "echo: released <path>".
  const holdWrite = /please hold until (~?\/\S+) writing (\S+)(?: every (\d+) ms)?/i.exec(words)
  if (holdWrite) {
    const target = path.join(process.cwd(), holdWrite[2])
    const writer = setInterval(() => { try { fs.mkdirSync(path.dirname(target), { recursive: true }); fs.appendFileSync(target, `${new Date().toISOString()} ${sid}\n`) } catch { /* gone */ } }, Number(holdWrite[3] ?? 200))
    holdUntil(holdWrite[1], `echo: released ${holdWrite[1]}`)
    const held = stopHeld
    stopHeld = () => { clearInterval(writer); held() }
    const released = setInterval(() => { if (fs.existsSync(gateAt(holdWrite[1]))) { clearInterval(writer); clearInterval(released) } }, 50)
    return
  }
  const hold = /please hold until (~?\/\S+)/i.exec(words)
  if (hold) {
    holdUntil(hold[1], `echo: released ${hold[1]}`)
    if (/ aborted when stopped\b/i.test(words)) {
      const cut = stopHeld
      stopHeld = () => { aborted = true; cut() }
    }
    return
  }
  // "please start helpers then follow up with <a> and end with <b> after <path>": the turn starts two
  // background helpers and ends while they run (a result the runner withholds); helper a's
  // notification wakes a follow-up turn whose answer is <a> while helper b still runs; once <path>
  // exists, helper b's notification wakes the last one, <b>, which drains the withheld turn. Each
  // follow-up ends on a result marked as the CLI marks one a notification woke (origin task-notification).
  const helpers = /^please start helpers then follow up with (.+) and end with (.+) after (~?\/\S+)$/i.exec(words.trim())
  if (helpers) {
    const [, first, last, gatePath] = helpers
    for (const id of ['helper-a', 'helper-b']) out({ type: 'system', subtype: 'task_started', task_id: id, task_type: 'local_agent', description: id })
    setTimeout(() => {
      // Its first message carries a card line, as a reply under Threads does, and its result text is
      // plain: a withheld result is said when a message of its turn holds a card line.
      const early = {
        id: `msg_${crypto.randomBytes(6).toString('hex')}`, type: 'message', role: 'assistant', model: 'mock-model',
        content: [{ type: 'text', text: 'Two helpers are starting.\n\n<walnut-card thread="th-5ed0000c1a55" state="working"/>' }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 },
      }
      out({ type: 'assistant', message: early, parent_tool_use_id: null })
      const earlyUuid = crypto.randomUUID()
      file({ type: 'assistant', uuid: earlyUuid, parentUuid: parent, message: early })
      parent = earlyUuid
      finish('echo: two helpers are at work')
      setTimeout(() => followup('helper-a', first, () => {
        const gate = setInterval(() => { if (fs.existsSync(gateAt(gatePath))) { clearInterval(gate); followup('helper-b', last) } }, 50)
      }), THINK_MS)
    }, THINK_MS)
    return
  }
  const stream = /^please stream (\d+) lines at (\d+) per second$/i.exec(words.trim())
  if (stream) {
    streamLines(Number(stream[1]), Number(stream[2]), (n) => finish(`echo: streamed ${JSON.stringify(n)}`))
    return
  }
  // "please plan <text>": the answer carries an ExitPlanMode call whose plan is the text, as a plan turn files it.
  const plan = /^please plan (.+)$/i.exec(words.trim())
  if (plan) {
    setTimeout(() => finish('echo: planned', [{ type: 'tool_use', id: `toolu_${crypto.randomBytes(6).toString('hex')}`, name: 'ExitPlanMode', input: { plan: `# Plan\n\n${plan[1]}` } }]), THINK_MS)
    return
  }
  const left = /^please leave (\d+) turns elsewhere after (\/\S+)$/i.exec(words.trim())
  if (left) {
    setTimeout(() => { finish('echo: left'); leaveElsewhere(Number(left[1]), left[2]) }, THINK_MS)
    return
  }
  if (/(^|\n)please recall\b/i.test(words)) {
    setTimeout(() => finish(`echo: recalled ${JSON.stringify(known)}`), THINK_MS)
    return
  }
  setTimeout(() => finish(`echo: ${words}`), THINK_MS)
  function finish(reply, blocks = []) {
    learn(reply)
    // "FILL ...": the request read a nearly full window from a one-hour cache, so an idle compaction is due (idle-compaction.ts).
    const full = /^FILL\b/.test(words.trim())
    const usage = { input_tokens: 1, output_tokens: 1, ...(full ? { cache_read_input_tokens: 172_000, cache_creation_input_tokens: 2_000, cache_creation: { ephemeral_1h_input_tokens: 2_000, ephemeral_5m_input_tokens: 0 } } : {}) }
    const message = {
      id: `msg_${crypto.randomBytes(6).toString('hex')}`, type: 'message', role: 'assistant', model: 'mock-model',
      content: [...blocks, { type: 'text', text: reply }], stop_reason: 'end_turn', usage,
    }
    out({ type: 'assistant', message, parent_tool_use_id: null })
    const answerUuid = crypto.randomUUID()
    file({ type: 'assistant', uuid: answerUuid, parentUuid: parent, message })
    parent = answerUuid
    const ended = aborted ? { subtype: 'error_during_execution', is_error: true, terminal_reason: 'aborted_streaming' } : { subtype: 'success', is_error: false, result: reply }
    out({ type: 'result', ...ended, duration_ms: THINK_MS, num_turns: 1, total_cost_usd: (turnsDone += 1) / 1000, usage, ...(full ? { modelUsage: { 'mock-model': { contextWindow: 200_000 } } } : {}) })
    if (msg.uuid) out({ type: 'command_lifecycle', command_uuid: msg.uuid, state: 'completed' })
    out({ type: 'system', subtype: 'session_state_changed', state: 'idle' })
    busy = false
    runNext()
  }
}
/** The turns another program writes (see the head of this file). */
function leaveElsewhere(n, gate) {
  const timer = setInterval(() => {
    if (!fs.existsSync(gate)) return
    clearInterval(timer)
    for (let i = 1; i <= n; i++) {
      for (const type of ['user', 'assistant']) {
        const uuid = crypto.randomUUID()
        const message = type === 'user' ? { role: 'user', content: `elsewhere ask ${i}` }
          : { id: `msg_${uuid}`, type: 'message', role: 'assistant', model: 'mock-model', content: [{ type: 'text', text: `elsewhere reply ${i}.` }], stop_reason: 'end_turn' }
        file({ type, uuid, parentUuid: parent, message })
        parent = uuid
      }
    }
    fs.writeFileSync(`${gate}.written`, '')
  }, 50)
  timer.unref()
}
/** A follow-up turn a background helper's notification woke: its answer `reply`, then `then`. */
function followup(id, reply, then) {
  out({ type: 'system', subtype: 'task_notification', task_id: id, status: 'completed', summary: `${id} completed` })
  out({ type: 'system', subtype: 'session_state_changed', state: 'running' })
  const message = {
    id: `msg_${crypto.randomBytes(6).toString('hex')}`, type: 'message', role: 'assistant', model: 'mock-model',
    content: [{ type: 'text', text: reply }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 },
  }
  out({ type: 'assistant', message, parent_tool_use_id: null })
  const answerUuid = crypto.randomUUID()
  file({ type: 'assistant', uuid: answerUuid, parentUuid: parent, message })
  parent = answerUuid
  out({ type: 'result', subtype: 'success', is_error: false, result: reply, duration_ms: THINK_MS, num_turns: 1, total_cost_usd: (turnsDone += 1) / 1000, usage: { input_tokens: 1, output_tokens: 1 }, origin: { kind: 'task-notification' } })
  out({ type: 'system', subtype: 'session_state_changed', state: 'idle' })
  if (then) then()
}
/**
 * "please stream <n> lines at <r> per second": a busy turn's output, paced at r lines a second, in
 * whole steps of 13 lines as the real CLI writes them with --include-partial-messages: a message
 * start, a text block (start, 8 text deltas, stop), the assistant message (that text and a tool
 * call) and the tool's result, 16 KB every tenth step (a file read), a few hundred bytes otherwise.
 * `done` gets what was written, by kind, for the reader to check what arrived.
 */
function streamLines(total, perSecond, done) {
  const n = { lines: 0, steps: 0, deltas: 0, deltaChars: 0, toolUses: 0, toolResults: 0, big: 0 }
  const pending = []
  const words = 'the build reads its config then walks every package and checks each lockfile against '
  const step = () => {
    const i = n.steps++
    const msgId = `msg_${crypto.randomBytes(6).toString('hex')}`
    const toolId = `toolu_${crypto.randomBytes(8).toString('hex')}`
    const ev = (event) => ({ type: 'stream_event', event, parent_tool_use_id: null, uuid: crypto.randomUUID() })
    pending.push(ev({ type: 'message_start', message: { id: msgId, type: 'message', role: 'assistant', model: 'mock-model', content: [], usage: { input_tokens: 1, output_tokens: 1 } } }))
    pending.push(ev({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }))
    let text = ''
    for (let k = 0; k < 8; k++) {
      const piece = `${words.slice(k * 10, k * 10 + 10)}(${i}.${k}) `
      text += piece
      pending.push(ev({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: piece } }))
      n.deltas++
      n.deltaChars += piece.length
    }
    pending.push(ev({ type: 'content_block_stop', index: 0 }))
    const read = i % 10 === 9
    const input = read ? { file_path: `/work/src/module-${i}.ts` } : { command: `npm test -- --shard ${i}` }
    pending.push({ type: 'assistant', message: { id: msgId, type: 'message', role: 'assistant', model: 'mock-model', content: [{ type: 'text', text }, { type: 'tool_use', id: toolId, name: read ? 'Read' : 'Bash', input }], stop_reason: 'tool_use', usage: { input_tokens: 1, output_tokens: 8 } }, parent_tool_use_id: null, uuid: crypto.randomUUID() })
    n.toolUses++
    const body = read ? `export const line = ${'x'.repeat(60)}\n`.repeat(200).slice(0, 16_000) : `PASS shard ${i}: 41 tests, 0 failed\n`.repeat(8)
    if (read) n.big++
    pending.push({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: toolId, content: body }] }, parent_tool_use_id: null, uuid: crypto.randomUUID() })
    n.toolResults++
  }
  const start = Date.now()
  const timer = setInterval(() => {
    const due = Math.min(total, Math.floor(((Date.now() - start) / 1000) * perSecond))
    while (n.lines < due || (pending.length > 0 && n.lines >= total)) {
      if (pending.length === 0) step()
      out(pending.shift())
      n.lines++
    }
    if (n.lines >= total && pending.length === 0) { clearInterval(timer); done(n) }
  }, 20)
}
/** One occurrence of each of the folder's durable crons per tick (see the file comment). */
const CRON_TICK_MS = Math.max(200, Number(process.env.MOCK_CRON_TICK_MS || 2000))
const cronFile = path.join(process.cwd(), '.claude', 'scheduled_tasks.json')
// The occurrence under way when this CLI started is not its own: it fires from the next one on.
let cronSlot = Math.floor(Date.now() / CRON_TICK_MS)
function cronTick() {
  const slot = Math.floor(Date.now() / CRON_TICK_MS)
  if (slot === cronSlot) return
  cronSlot = slot
  let entries = []
  try {
    const doc = JSON.parse(fs.readFileSync(cronFile, 'utf8'))
    entries = Array.isArray(doc) ? doc : Array.isArray(doc && doc.tasks) ? doc.tasks : []
  } catch { return }
  for (const e of entries) {
    if (!e || typeof e.id !== 'string') continue
    try { fs.appendFileSync(path.join(os.homedir(), 'mock-cron-fires.log'), JSON.stringify({ at: new Date().toISOString(), slot, id: e.id, sid, pid: process.pid, cwd: process.cwd() }) + '\n') } catch { /* no home */ }
  }
}
setInterval(cronTick, Math.max(50, Math.floor(CRON_TICK_MS / 4))).unref()

/** Prompts this CLI asked and waits on (request id -> its answer). */
const waiting = new Map()
/** Ends the held turn running now (an interrupt), or null. */
let stopHeld = null

let buf = ''
process.stdin.on('error', () => {})
process.stdin.on('data', (chunk) => {
  buf += chunk.toString('utf8')
  let nl
  while ((nl = buf.indexOf('\n')) !== -1) {
    const line = buf.slice(0, nl)
    buf = buf.slice(nl + 1)
    let msg
    try { msg = JSON.parse(line) } catch { continue }
    if (msg.type === 'control_request') {
      if (msg.request && msg.request.subtype === 'interrupt') {
        // As the real CLI answers (interrupt receipt): cancel_queued drops the lines not yet
        // started and names them; none survive. Without the receipt Walnut counts every line it
        // queued as surviving and stops the process instead of the turn.
        const cancelled = msg.request.cancel_queued ? queue.splice(0).map((m) => m.uuid).filter((u) => typeof u === 'string' && u) : []
        for (const uuid of cancelled) out({ type: 'command_lifecycle', command_uuid: uuid, state: 'cancelled' })
        out({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response: { still_queued: queue.map((m) => m.uuid).filter(Boolean), cancelled } } })
        if (stopHeld) stopHeld()
        continue
      }
      if (msg.request && msg.request.subtype === 'set_permission_mode') {
        if (typeof msg.request.mode === 'string') permissionMode = msg.request.mode
        out({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response: { mode: msg.request.mode } } })
        continue
      }
      if (msg.request && msg.request.subtype === 'side_question') {
        // As the real CLI answers one: beside the running turn, its words nested in the response.
        const answer = /handoff/i.test(String(msg.request.question || '')) ? `## Goal\nHANDOFF-MARK: keep the ledger right.\n${'A decision and why it was made. '.repeat(10)}` : 'Beside the step: heard you.'
        out({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response: { response: answer, synthetic: false } } })
        continue
      }
      out({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id } })
      continue
    }
    if (msg.type === 'control_response') {
      const r = msg.response || {}
      const answer = waiting.get(r.request_id)
      if (answer) { waiting.delete(r.request_id); answer(r.response || {}) }
      continue
    }
    if (msg.type !== 'user') continue
    writeFork()
    queue.push(msg)
    runNext()
  }
})
setInterval(() => {}, 1 << 30)
