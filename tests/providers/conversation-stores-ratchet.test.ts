/**
 * Ratchet: every place Walnut's home manifest (src/core/home-manifest/) lists that may hold
 * conversation text has been judged for the transcript read guard
 * (src/providers/conversation-stores.ts, transcript-read-guard-hook.ts). An entry whose id, path
 * or description speaks of sessions, transcripts, streams, chats, threads, history, messages,
 * answers, replicas, search or voice fails here until it is put in HOLDS_CONVERSATIONS (and the
 * guard refuses a bulk read of it, checked below) or in NO_CONVERSATIONS with the reason.
 *
 * Paths are made up (/home/u, the test process's own temp home): nothing reads a real store; the
 * hook only reads its stdin.
 */
import { describe, it, expect } from 'vitest'
import { spawnSync } from 'node:child_process'
import { homeEntries, outsideHomeEntries } from '../../src/core/home-manifest/index.js'
import type { OutsideRoot } from '../../src/core/home-manifest/index.js'
import { WALNUT_HOME } from '../../src/constants.js'
import { TRANSCRIPT_READ_GUARD_COMMAND } from '../../src/providers/transcript-read-guard-hook.js'
import { guardedPath } from '../setup/exec-guard.js'

const MAY_HOLD = /transcript|stream|conversation|chat|thread|history|session|journal|message|answer|replica|search|voice|recording|ask/i

/** Manifest ids whose files hold conversation text: a bulk read of each is refused. */
const HOLDS_CONVERSATIONS = [
  'sessions-db', 'sessions-dir', 'user-asks', 'side-questions', 'org.threads-db', 'org.threads-backup', 'voice-archive',
  'conversations', 'chat-history', 'conversation-bodies', 'search-index', 'cache.search-replica-db', 'cache.thread-search-db',
  'cache.history', 'cache.host-answers', 'cache.history-tail-windows', 'cache.projections', 'cache.transcripts', 'cache.replica',
  'local.ai', 'tmp.stt-recordings', 'tmp.stt-takes', 'tmp.recordings', 'recordings-legacy', 'stt-debug-legacy', 'tmp.streams', 'tmp.offline-host', 'tmp.host-replica',
  'claude.projects', 'log-dir.streams', 'home.host-replica',
]

/** Manifest ids that match MAY_HOLD but hold no conversation records an agent must not read in bulk. */
const NO_CONVERSATIONS: Record<string, string> = {
  'sessions-json': 'session metadata (ids, titles, folders)',
  'session-queue': 'messages waiting to be sent, gone once sent', 'session-queue-spool': 'the same queue, spilled',
  'session-saved': 'drafts saved in a composer', 'session-requests': 'reply deadlines', 'hint-registry-since': 'a date',
  'session-audit': 'an audit of session actions', 'kept-asks': 'sign-in and upload asks', 'org': 'the org root; its thread stores are listed',
  'claude-md': 'instructions', 'ask-walnut-launch': 'a model pick', 'cron-audit': 'trigger checks',
  'config-history': 'config copies', 'host-history-readers': 'host names', 'frequent-dirs': 'folders', 'session-channel': 'session facts, no text',
  'browser-replays': 'browser steps', 'replica-devices': 'devices', 'tmp': 'scratch root; its stores are listed', 'data-repo': 'git history of synced task files',
  'last-compaction-legacy': 'a watermark', 'sessions-db-legacy': 'an empty file',
  'cache.leader-op-redelivered': 'trigger bookkeeping', 'cache.asked-starts': 'start asks', 'cache.leader-deferred-work': 'outward work held',
  'cache.status-riding': 'status lines', 'cache.held-notices': 'notices', 'cache.status-reconcile': 'status asks',
  'cache.thread-answer-reach': 'read offsets', 'cache.control-queue': 'metadata patches', 'cache.send-queue': 'messages waiting for a host, gone once sent',
  'cache.cloud-chat-outbox': 'chat turns waiting for the leader, gone once sent', 'cache.journal': 'task ops waiting to drain',
  'cache.replica-overlay': 'task changes', 'cache.plugin-send-journal': 'plugin sends', 'cache.companion-conversation-edits': 'edit marks',
  'cache.idle-stop-declined': 'idle stops', 'cache.delivery-ledger': 'delivery steps, no text', 'cache.loaded-tools': 'tool names',
  'cache.cloud-chat-lanes': 'catch-up marks', 'cache.search-replica': 'copy state', 'cache.task-replica': 'copy state',
  'cache.task-replica-leader': 'a leader id', 'cache.host-replica': 'copy manifests', 'cache.history-archive-due': 'a date',
  'cache.slash-palette': 'command lists', 'cache.session-costs': 'costs', 'cache.history-dead-sets': 'line numbers',
  'cache.host-history-bases': 'row hashes', 'cache.transcript-export-memo': 'export keys', 'cache.transcript-archive-heads': 'stamps',
  'cache.session-changes': 'file snapshots', 'cache.diff-summaries': 'diff summaries', 'local.drafts': 'unsent drafts',
  'local.led-asks': 'approvals', 'local.push-test': 'a test push request and its result: times and counts',
  'local.feature-nodes': 'a connection journal', 'local.held-session-marks': 'engine marks',
  'local.check-answer-repeats': 'counters', 'local.spawn-journal': 'session starts', 'local.cli-owners': 'process owners',
  'local.acp-runtimes': 'worker owners', 'local.session-request-clock': 'a clock', 'local.demo-session-ownership': 'demo owners',
  'sync.plugin-sync-streaks': 'outage times', 'tmp.file-history': 'snapshots of files the user opened', 'tmp.spawned-sessions': 'session starts',
  'browser-replays.index': 'browser steps', 'vault-in-home.sessions': 'vault unlocks', 'state.vault.sessions': 'vault unlocks',
  'state.tasks': "task folders, the agents' own", 'state.console': 'a console address', 'state.clone-identity': 'clone marks',
  'daemon-dir': "the Walnut server's root; its streams are listed", 'daemon-dir.external-scan-verdicts': 'scan verdicts',
  'log-dir': 'the log root; its streams are listed', 'log-dir.images': 'pasted images', 'home.session-host-launch': 'a launcher',
  'private-tasks': 'task approvals', 'subtask-notices': 'notices', 'source-task-claims': 'claims', 'credential-originals': 'masked words (another guard)',
  'focus-spaces': 'views', 'memory': 'agent memory, read through memory_read', 'memory-legacy': 'memory', 'artifacts': 'task notes',
  'agent-memory-legacy': 'task memory', 'agent-skills-legacy': 'skills', 'triggers': 'check scripts', 'stt-vocab-legacy': 'vocabulary',
  'locked-notes-wipe-pending': 'a flag', 'approvals': 'approval requests', 'stt-compare': 'voice accuracy takes',
  'notes-index': 'notes structure', 'models': 'a model', 'obsidian-search': 'notes embeddings', 'smart-env': 'notes embeddings',
'tasks-db-legacy': 'an empty file', 'cache.task-queue': 'task ops',
  'cache.companion-bases': 'merge bases', 'tasks': 'tasks', 'cache.task-dir-size-notices': 'notices',
  'recording-state-legacy': 'capture state', 'cache.models': 'a model', 'local.stt-learned': 'word corrections',
  'local.sign-in-state': 'a sign-in owner', 'local.stt-media-hold': 'a media pause', 'local.demo-sign-ins': 'demo sign-in asks',
  'tmp.recording-state': 'capture state', 'tasks.db': 'the task database', 'config.stt-vocab': 'vocabulary',
  'state.approvals': 'approval wait tokens', 'share.bin': 'binaries', 'share.stt-llama': 'a voice runtime',
  'share.stt-mlx': 'a voice runtime', 'share.tts-mlx': 'a voice runtime',
}

const ROOTS: Record<OutsideRoot, string> = {
  'xdg-state': '/home/u/.local/state', 'xdg-data': '/home/u/.local/share', 'claude-home': '/home/u/.claude',
  'daemon-dir': '/home/u/.cache/open-walnut', 'log-dir': '/tmp/open-walnut', 'user-home': '/home/u',
}

function entries(): Array<{ id: string; abs: string; kind: string; text: string }> {
  return [
    ...homeEntries().map((e) => ({ id: e.id, abs: `${WALNUT_HOME}/${e.path}`, kind: String(e.kind), text: `${e.id} ${e.path} ${e.what}` })),
    ...outsideHomeEntries().map((e) => ({ id: e.id, abs: e.path ? `${ROOTS[e.root]}/${e.path}` : ROOTS[e.root], kind: String(e.kind), text: `${e.id} ${e.root} ${e.path} ${e.what}` })),
  ]
}

function refused(tool: string, input: Record<string, unknown>): boolean {
  const stdin = JSON.stringify({ cwd: '/home/u/work', hook_event_name: 'PreToolUse', tool_name: tool, tool_input: input })
  const r = spawnSync('/bin/sh', ['-c', TRANSCRIPT_READ_GUARD_COMMAND], { input: stdin, encoding: 'utf8', env: { PATH: guardedPath([], '/usr/bin:/bin'), HOME: '/home/u' } })
  return r.stdout.includes('"permissionDecision":"deny"')
}

describe('conversation stores ratchet', () => {
  it('every manifest entry that may hold conversation text is judged', () => {
    const all = entries()
    expect(all.length).toBeGreaterThan(150)
    const unjudged = all.filter((e) => MAY_HOLD.test(e.text) && !HOLDS_CONVERSATIONS.includes(e.id) && !(e.id in NO_CONVERSATIONS)).map((e) => e.id)
    expect(unjudged, 'a manifest entry may hold conversations: add it to CONVERSATION_STORES (src/providers/conversation-stores.ts) and HOLDS_CONVERSATIONS, or to NO_CONVERSATIONS with why').toEqual([])
    const gone = [...HOLDS_CONVERSATIONS, ...Object.keys(NO_CONVERSATIONS)].filter((id) => !all.some((e) => e.id === id))
    expect(gone, 'listed here but no longer in the manifest').toEqual([])
  })

  for (const id of HOLDS_CONVERSATIONS) {
    it(`refuses a bulk read of ${id}`, () => {
      const e = entries().find((x) => x.id === id)
      expect(e, id).toBeTruthy()
      if (e!.kind === 'dir') {
        expect(refused('Bash', { command: `cat ${e!.abs}/*` }), `cat ${e!.abs}/*`).toBe(true)
        expect(refused('Bash', { command: `grep -rn x ${e!.abs}` }), `grep -rn x ${e!.abs}`).toBe(true)
      } else if (e!.kind === 'sqlite' || id === 'chat-history') {
        expect(refused('Read', { file_path: e!.abs }), `Read ${e!.abs}`).toBe(true)
        expect(refused('Bash', { command: `sqlite3 ${e!.abs} .dump` }), `sqlite3 ${e!.abs}`).toBe(true)
      } else {
        throw new Error(`${id}: a ${e!.kind} entry; say here how a bulk read of it looks`)
      }
    })
  }
})
