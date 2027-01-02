/**
 * What a start named stays with its task until it has a session (src/core/sessions/kept-start.ts).
 * 2026-12-30: tasks created for one host and folder were refused because that host was full; the
 * refusal said to retry by id, and the retry ran on the project's default host, in another folder.
 */
import { describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('kept-start'))

import { updateConfig } from '../../../src/core/config-manager.js'
import { choicesElsewhere, keptStartFields, usedUpStart, withKeptStart } from '../../../src/core/sessions/kept-start.js'
import type { SessionStartParams } from '../../../src/core/sessions/task-start.js'

const base = { taskIdPrefix: 't1', source: 'api-v1' }
const start = (p: Partial<SessionStartParams>): SessionStartParams => ({ ...base, ...p })
/** The task after `asked` did not run on `host`, then a retry with `retry`. */
const retried = async (asked: Partial<SessionStartParams>, retry: Partial<SessionStartParams> = {}, host = '__local__') =>
  withKeptStart({ ...keptStartFields({}, start(asked), host, asked.mode !== undefined) }, start(retry))

describe('a retry of a start that did not run', () => {
  it('runs where and how the first was to run', async () => {
    await updateConfig({ hosts: { lagoon: { hostname: 'lagoon.example.test', enabled: true } } } as never)
    const asked = { host: 'lagoon', cwd: '/srv/pier', cwdChosen: true, createCwd: true, model: 'opus', effort: 'high' as const, mode: 'plan', noWorkspace: true }
    expect(await retried(asked)).toEqual(start(asked))
    expect(await retried({ host: 'lagoon', cwd: '/srv/pier', engine: 'codex', workspace: { provider: 'git-worktree', inputs: { branch: 'x' } } }))
      .toMatchObject({ host: 'lagoon', cwd: '/srv/pier', engine: 'codex', workspace: { provider: 'git-worktree', inputs: { branch: 'x' } } })
  })

  it('a folder named alone is kept with the host it was to run on; a host alone names no folder', async () => {
    expect(await retried({ cwd: '/srv/pier' }, {}, 'lagoon')).toMatchObject({ host: 'lagoon', cwd: '/srv/pier' })
    expect(await retried({ host: 'lagoon' })).toEqual(start({ host: 'lagoon' }))
    expect(keptStartFields({}, start({ cwd: '/srv/pier' }), undefined, false)).toBeNull()
  })

  it('a start that names its own wins, and settings about the old folder do not follow it', async () => {
    const asked = { host: 'lagoon', cwd: '/srv/pier', noWorkspace: true, mode: 'plan', model: 'opus' }
    expect(await retried(asked, { host: '__local__' })).toEqual(start({ host: '__local__', mode: 'plan', model: 'opus' }))
    expect(await retried(asked, { mode: 'bypass', engine: 'codex' })).toEqual(start({ host: 'lagoon', cwd: '/srv/pier', noWorkspace: true, mode: 'bypass', engine: 'codex' }))
    // Fixing a missing folder keeps the folder.
    expect(await retried(asked, { createCwd: true })).toMatchObject({ host: 'lagoon', cwd: '/srv/pier', createCwd: true })
  })

  it('a host removed since is no place any more; a mode nobody named, a pod and a selector are not kept', async () => {
    expect((await retried({ host: 'gone-host', cwd: '/srv/pier' })).host).toBeUndefined()
    expect(keptStartFields({}, start({ mode: 'default' }), '__local__', false)).toBeNull()
    expect(keptStartFields({}, start({ host: 'pod:kind' }), '__local__', false)).toBeNull()
    expect(keptStartFields({}, start({ host: '@ios' }), '__local__', false)).toBeNull()
  })

  it('what a move said of its files stays while the start keeps its host; a started session uses all of it up', () => {
    const moved = { start_host: { host: 'lagoon', at: 'x', note: 'What went along.' } }
    expect(keptStartFields(moved, start({ host: 'lagoon' }), undefined, false)).toBeNull()
    expect(keptStartFields(moved, start({ host: 'lagoon', cwd: '/srv/pier' }), undefined, false)?.start_host).toMatchObject({ host: 'lagoon', cwd: '/srv/pier', note: 'What went along.' })
    expect(keptStartFields(moved, start({ host: 'local' }), undefined, false)?.start_host).toEqual({ host: '__local__', at: expect.any(String) })
    // A move to another folder leaves the choices about the old one behind.
    expect(choicesElsewhere({ mode: 'plan', no_workspace: true, create_cwd: true, cwd_chosen: true, workspace: { provider: 'x' } })).toEqual({ mode: 'plan' })
    expect(usedUpStart({ ...moved, start_choices: { mode: 'plan' } })).toEqual({ start_host: null, start_choices: null })
  })
})

describe('no launch setting is left out', () => {
  /** Settings of a start that are not kept, each with why. A new one is decided here or in kept-start.ts. */
  const NOT_KEPT: Record<string, string> = {
    taskIdPrefix: 'the task', requestedAt: 'this ask', message: 'the retry\'s own, else the task\'s description', firstLineUuid: 'this ask', idle: 'an engine switch\'s',
    builtMessage: 'the message as it was first built, this ask\'s', podFrom: 'a pod is asked for by Task.pod', userRequest: 'the user\'s words for one start', expectReply: 'the asker\'s', replyTimeoutSecs: 'the asker\'s', handsOn: 'the asker\'s',
    callerSid: 'who asks', callerJob: 'who asks', callerProgram: 'who asks', callerUnproven: 'who asks', startAttemptId: 'a confirmed plan\'s', source: 'who asks',
    awaitStart: 'how the call answers', answerWithinMs: 'how the call answers', ownMove: 'a move\'s', forkedFromSessionId: 'a move\'s', codexPreset: 'a move\'s',
    subagentModel: 'a move\'s', forkCut: 'a move\'s', byPerson: 'who asks', messageId: 'this ask', fixesHost: 'kept as Task.relief', queuedAt: 'the queue\'s', withCreate: 'the create it came with',
  }
  it('every field of a start is kept or named here with why', () => {
    const file = path.join(import.meta.dirname, '../../../src/core/sessions/task-start.ts')
    const src = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest)
    const decl = src.statements.find((s): s is ts.InterfaceDeclaration => ts.isInterfaceDeclaration(s) && s.name.text === 'SessionStartParams')!
    const fields = decl.members.map((m) => (m.name as ts.Identifier).text)
    const kept = fs.readFileSync(path.join(import.meta.dirname, '../../../src/core/sessions/kept-start.ts'), 'utf8')
    expect(fields.length).toBeGreaterThan(20)
    expect(fields.filter((f) => !NOT_KEPT[f] && !new RegExp(`asked\\.${f}\\b`).test(kept))).toEqual([])
  })
})
