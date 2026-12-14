/**
 * Ratchet: every Walnut store that holds conversation text is one the transcript read guard
 * refuses to let an agent read in bulk (src/providers/conversation-stores.ts,
 * transcript-read-guard-hook.ts), and every path constant in src/constants.ts has been judged
 * for it. A new constant fails here until it is put in CONVERSATION_STORES below (and the guard
 * then refuses a bulk read of it) or in NOT_CONVERSATIONS with the reason it holds none.
 *
 * The paths are this test process's own (constants.ts points tests at a temp home), so the
 * check never names the user's real stores; the hook only reads its stdin.
 */
import { describe, it, expect } from 'vitest'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import * as C from '../../src/constants.js'
import { threadsDir } from '../../src/core/org/threads-sync.js'
import { TRANSCRIPT_READ_GUARD_COMMAND } from '../../src/providers/transcript-read-guard-hook.js'
import { guardedPath } from '../setup/exec-guard.js'

/** Constants whose files hold conversation text: a bulk read of each must be refused. */
const CONVERSATION_STORES: Record<string, string> = {
  SESSIONS_DIR: 'session summaries',
  HISTORY_CACHE_DIR: 'parsed session histories',
  PROJECTION_CACHE_DIR: 'chat projections',
  TRANSCRIPT_CACHE_DIR: 'copies of remote transcripts',
  CHAT_HISTORY_FILE: "Main's and agents' chat histories (chat-history-<agent>.json beside it)",
  CONVERSATIONS_DIR: 'agent conversations',
  SESSION_STREAMS_DIR: 'every session stream, message by message',
}

/** Path constants judged to hold no conversation records an agent must not read in bulk. */
const NOT_CONVERSATIONS: Record<string, string> = {
  WALNUT_HOME: 'the root: its stores are listed one by one',
  TASKS_DIR: 'tasks', TASKS_FILE: 'tasks', ARCHIVE_DIR: 'archived tasks',
  MEMORY_DIR: 'agent memory (read through memory_read)', PROJECTS_DIR: 'project memory', DAILY_DIR: 'daily memory notes',
  MEMORY_FILE: 'memory', USER_FILE: 'the user profile agents read', LEGACY_MEMORY_FILE: 'memory', PROJECTS_MEMORY_DIR: 'project memory',
  TOPICS_DIR: 'memory topics', COMPACTION_DIR: 'working-memory compaction notes', MEMORY_INDEX_FILE: 'memory index', WORKING_MEMORY_FILE: 'working memory',
  CONFIG_FILE: 'config', SYNC_DIR: 'sync state', PLUGIN_STORES_DIR: 'plugin state', SESSIONS_FILE: 'session metadata (ids, titles, folders)',
  CLAUDE_HOME: 'the root: its transcripts are matched by path', CLAUDE_SKILLS_DIR: 'skills', CLAUDE_SETTINGS_FILE: 'settings',
  CLAUDE_PLUGINS_DIR: 'plugins', CLAUDE_CREDENTIALS_FILE: 'credentials (other guards)',
  HOST_ANSWERS_CACHE_DIR: 'host answers cache', TASK_QUEUE_DIR: 'queued task ops', CONTROL_QUEUE_DIR: 'queued control ops',
  SEND_QUEUE_DIR: 'queued sends', LEADER_STATE_DIR: 'leader state', HOST_LINK_LEDGER_FILE: 'link ledger', SLEEP_LEDGER_FILE: 'sleep ledger',
  IDLE_STOP_DECLINED_FILE: 'idle stop ledger', SERVER_ALIVE_FILE: 'heartbeat', HUMAN_INBOX_QUEUE_DIR: 'queued letters',
  HOST_MODEL_CATALOG_FILE: 'model catalogs', HOOK_LOG_FILE: 'hook errors',
  GLOBAL_SKILLS_DIR: 'skills', CRON_FILE: 'crons', USAGE_DB_FILE: 'token counts',
  LOG_DIR: 'the log root: its streams are listed', KEPT_LOG_DIR: 'logs', PHONE_LOG_DIR: 'phone logs', SERVER_LOG_DIR: 'server logs',
  DEMO_TERMINAL_DIR: 'terminal sockets', SESSION_QUEUE_FILE: 'pending sends', IMAGES_DIR: 'images', REMOTE_IMAGES_DIR: 'images',
  MOBILE_STAGED_IMAGES_DIR: 'images', PASTES_DIR: 'pastes', COMMANDS_DIR: 'commands', BUILTIN_COMMANDS_DIR: 'commands',
  BUILTIN_SKILLS_DIR: 'skills', FREQUENT_DIRS_FILE: 'folders', ASK_WALNUT_LAUNCH_FILE: 'launcher', MENTION_DIRS_FILE: 'folders',
  NOTES_DIR: 'notes', REPOSITORIES_DIR: 'repositories', REPOS_MEMORY_DIR: 'repo memory', CONFIG_SHARE_DIR: 'shared config',
  UI_PREFS_FILE: 'ui prefs', STT_VOCAB_FILE: 'vocabulary', TMP_DIR: 'temp root (its journals are listed)', RECORDINGS_DIR: 'recordings',
  DAEMON_BINARIES_DIR: 'binaries', WALNUT_INSTALL_DIR: 'install', WALNUT_PACKAGE_ROOT: 'package',
}

function refused(command: string): boolean {
  const stdin = JSON.stringify({ cwd: '/home/u/work', hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command } })
  const r = spawnSync('/bin/sh', ['-c', TRANSCRIPT_READ_GUARD_COMMAND], { input: stdin, encoding: 'utf8', env: { PATH: guardedPath([], '/usr/bin:/bin'), HOME: '/home/u' } })
  return r.stdout.includes('"permissionDecision":"deny"')
}

describe('conversation stores ratchet', () => {
  it('every path constant in src/constants.ts is judged for the transcript read guard', () => {
    const src = fs.readFileSync(path.join(__dirname, '../../src/constants.ts'), 'utf8')
    const names = [...src.matchAll(/^export const ([A-Z][A-Z0-9_]*)\s*(?::[^=]+)?=\s*(?:path\.(?:join|resolve)|\(\(\) =>|localLogDirChoice|chooseKeptLogDir|IS_DEMO|resolveOpenWalnutHome)/gm)].map((m) => m[1])
    expect(names.length).toBeGreaterThan(60)
    const unjudged = names.filter((n) => !(n in CONVERSATION_STORES) && !(n in NOT_CONVERSATIONS))
    expect(unjudged, 'a new path constant: does it hold conversation text? Put it in CONVERSATION_STORES (and in src/providers/conversation-stores.ts) or NOT_CONVERSATIONS').toEqual([])
  })

  for (const [name, what] of Object.entries(CONVERSATION_STORES)) {
    it(`refuses a bulk read of ${name} (${what})`, () => {
      const p = (C as unknown as Record<string, string>)[name]
      expect(typeof p).toBe('string')
      if (name.endsWith('_FILE')) expect(refused(`cat ${p.replace(/\.json$/, '')}-*.json`)).toBe(true)
      else {
        expect(refused(`cat ${p}/*`)).toBe(true)
        expect(refused(`grep -rn x ${p}`)).toBe(true)
      }
    })
  }

  it("refuses a bulk read of the Threads store, its files and its database", () => {
    const dir = threadsDir()
    expect(refused(`cat ${dir}/*.json`)).toBe(true)
    expect(refused(`sqlite3 ${dir}.sqlite .dump`)).toBe(true)
    expect(refused(`cat ${dir}/one-task.json`)).toBe(false)
  })
})
