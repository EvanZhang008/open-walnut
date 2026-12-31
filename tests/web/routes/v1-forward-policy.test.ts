/**
 * What crosses from the companion to the Mac (src/web/v1-forward/policy.ts):
 * which routes the companion keeps, which paths are acceptable, which headers
 * cross either way. Both boxes read this table, so a mistake here is a mistake
 * on both.
 */
import { describe, expect, it } from 'vitest'
import {
  companionAnswers, consoleReadKindOf, forwardRequestHeaders, forwardResponseHeaders, parseConsoleCopyCall, parseForwardUrl, phoneCopyReadOf,
} from '../../../src/web/v1-forward/policy.js'
import { isPersonCaller } from '../../../src/web/routes/person-caller.js'
import { forwardProofHeader } from '../../../src/lib/forward-proof.js'

describe('companionAnswers: the routes the companion keeps', () => {
  it.each([
    ['GET', '/events', 'stream'],
    ['GET', '/sessions/abc/stream', 'stream'],
    ['GET', '/conversations/c1/stream', 'stream'],
    ['POST', '/sessions/abc/messages', 'send'],
    ['POST', '/conversations/c1/messages', 'send'],
    ['GET', '/sessions/abc/messages/qm-mobile-1', 'send'],
    ['GET', '/sessions/abc/queue', 'send'],
    ['POST', '/sessions/abc/terminate', 'send'],
    // The context a send's object-context hint names is kept where the console's send renders it.
    ['POST', '/hints/context', 'send'],
    ['GET', '/conversations', 'chat'],
    ['POST', '/conversations', 'chat'],
    ['GET', '/conversations/c1/messages', 'chat'],
    ['DELETE', '/conversations/c1', 'chat'],
    ['POST', '/devices/self', 'identity'],
    ['POST', '/devices/adopt', 'identity'],
    ['GET', '/status', 'identity'],
    ['GET', '/canary', 'identity'],
    ['GET', '/me', 'identity'],
    ['GET', '/me/open', 'identity'],
    ['GET', '/instance', 'identity'],
    ['GET', '/routes', 'identity'],
    ['POST', '/client-logs', 'identity'],
    ['GET', '/media', 'bytes'],
    ['POST', '/stt/transcribe', 'bytes'],
    // Only the vocabulary itself leaves the bytes rule.
    ['GET', '/stt/vocabulary', 'bytes'],
    ['POST', '/stt/vocab/words', 'bytes'],
    ['GET', '/file-content', 'bytes'],
    ['PUT', '/file-content', 'bytes'],
    ['GET', '/file-raw/devbox/a/b.png', 'bytes'],
    ['GET', '/notes/attachment', 'bytes'],
    ['DELETE', '/notes/attachment/a/b.png', 'bytes'],
    ['GET', '/human-inbox/l1/body', 'bytes'],
    ['POST', '/health/sync', 'device-data'],
    ['GET', '/places/status', 'device-data'],
    ['POST', '/time/heartbeats', 'device-data'],
    ['GET', '/vault/status', 'secret'],
    ['POST', '/vault/unlock', 'secret'],
    ['GET', '/vault/items/i1', 'secret'],
    ['GET', '/vault/sealed/x', 'secret'],
    ['POST', '/vault/sealed/items/x', 'secret'],
    ['GET', '/vault/sealedx', 'secret'],
    // Express routes ignore case, so a case variant of a kept path stays here too.
    ['GET', '/Vault/items/i1', 'secret'],
    ['POST', '/VAULT/unlock', 'secret'],
    ['GET', '/vault/Sealed/x', 'secret'],
    ['GET', '/Tasks/t1', 'task-copy'],
    ['GET', '/Sessions/abc/Transcript', 'paged'],
    ['GET', '/tasks', 'task-copy'],
    ['HEAD', '/tasks', 'task-copy'],
    ['GET', '/tasks/t1', 'task-copy'],
    ['GET', '/tasks/meta/tags', 'task-copy'],
    ['GET', '/focus', 'task-copy'],
    ['GET', '/tasks/t1/brief', 'task-copy'],
    ['GET', '/tasks/t1/agent-memory', 'task-copy'],
    ['GET', '/tasks/t1/watch', 'task-copy'],
    ['GET', '/sessions', 'paged'],
    ['GET', '/sessions/abc/transcript', 'paged'],
    ['GET', '/sessions/abc/history', 'paged'],
    ['GET', '/sessions/launch-options', 'launch'],
    ['POST', '/sessions', 'launch'],
    // A node's connection journal is on the server it attaches to.
    ['GET', '/feature-nodes/connections', 'feature-nodes'],
    ['HEAD', '/feature-nodes/connections', 'feature-nodes'],
  ])('%s %s stays on the companion (%s)', (method, rel, why) => {
    expect(companionAnswers(method, rel)).toBe(why)
  })

  it.each([
    // Task writes go to the Mac while it answers: one writer (replica plan WP13).
    ['POST', '/tasks'],
    ['PATCH', '/tasks/t1'],
    ['POST', '/tasks/t1/complete'],
    ['DELETE', '/tasks/t1'],
    ['PUT', '/focus/reorder'],
    ['GET', '/usage/overview'],
    // The mode a start runs in is the Mac's settings, never the companion's.
    ['GET', '/sessions/launch-mode'],
    // The vault's ciphertext for a device that opens it itself (routes/vault-sealed-v1.ts).
    ['GET', '/vault/sealed'],
    ['POST', '/vault/sealed/items'],
    ['GET', '/usage/summary'],
    ['PATCH', '/projects/Acme'],
    ['DELETE', '/projects/Acme'],
    ['GET', '/notes/content/Projects/Release.md'],
    ['PUT', '/notes/content/Projects/Release.md'],
    ['GET', '/search'],
    ['GET', '/routines'],
    ['POST', '/routines/r1/run'],
    ['GET', '/human-inbox'],
    ['POST', '/human-inbox/l1/answer'],
    ['GET', '/human-inbox/l1'],
    ['GET', '/human-inbox/l1/bodyguard'],
    ['GET', '/tasks/t1/board'],
    ['PUT', '/tasks/t1/board'],
    ['POST', '/tasks/t1/board/edits'],
    ['PUT', '/tasks/t1/board/cards/t2'],
    // The transfer options read the hosts and their profiles, which the task copy does not hold.
    ['GET', '/tasks/t1/transfer-options'],
    ['GET', '/tasks/t1/transfer-options-x'],
    ['GET', '/tasks/t1/threads'],
    ['GET', '/tasks/t1/threads/th-1'],
    ['GET', '/tasks/t1/sessions'],
    ['GET', '/tasks/t1/wake-sources'],
    ['GET', '/tasks/t1/brief/extra'],
    ['HEAD', '/tasks/t1/transfer-options'],
    // The vocabulary is the Mac's word list (stage 4d): read and added there while it answers.
    ['GET', '/stt/vocab'],
    ['POST', '/stt/vocab'],
    ['POST', '/stt/warmup'],
    // The Life Tracker's images went with the feature (2026-10-31): no route on either box answers them.
    ['GET', '/timeline/images/2026-10-07/a.jpg'],
    ['GET', '/sessions/abc'],
    ['GET', '/sessions/abc/model-options'],
    ['POST', '/sessions/abc/model'],
    ['PATCH', '/sessions/abc/queue/qm-1'],
    ['DELETE', '/sessions/abc/queue/qm-1'],
    ['POST', '/sessions/abc/restart'],
    ['GET', '/sessions/recent'],
    ['POST', '/actions/invoke'],
    ['GET', '/memory/user'],
    ['GET', '/memory/global'],
    ['POST', '/feature-nodes/connections'],
    ['GET', '/feature-nodes/connections/extra'],
  ])('%s %s goes to the Mac while it answers', (method, rel) => {
    expect(companionAnswers(method, rel)).toBeNull()
  })

  // The r4d gate's R6: the GET-only kept routes forwarded a HEAD to the Mac.
  it('a HEAD is kept or forwarded exactly as its GET is', () => {
    for (const rel of ['/sessions/abc/messages/qm-mobile-1', '/sessions/abc/queue', '/sessions', '/sessions/abc/transcript', '/me', '/tasks']) {
      expect(companionAnswers('HEAD', rel), rel).toBe(companionAnswers('GET', rel))
      expect(companionAnswers('head', rel), rel).not.toBeNull()
    }
    for (const rel of ['/sessions/abc', '/sessions/abc/model-options', '/usage/overview']) {
      expect(companionAnswers('HEAD', rel), rel).toBeNull()
    }
    // HEAD reads like GET only: it never takes a POST-only route.
    expect(companionAnswers('HEAD', '/sessions/abc/terminate')).toBeNull()
    expect(companionAnswers('HEAD', '/sessions/abc/messages')).toBeNull()
  })

  it('a session path that only begins like a kept one goes to the Mac', () => {
    expect(companionAnswers('GET', '/sessions/abc/streamer')).toBeNull()
    expect(companionAnswers('GET', '/statusboard')).toBeNull()
    expect(companionAnswers('GET', '/mediator')).toBeNull()
    expect(companionAnswers('GET', '/tasksets')).toBeNull()
    expect(companionAnswers('GET', '/conversationsx')).toBeNull()
  })
})

describe('parseForwardUrl', () => {
  it('takes a /api/v1 path with its query', () => {
    expect(parseForwardUrl('/api/v1/usage/daily?days=7&x=%20y')).toEqual({
      rel: '/usage/daily', pathname: '/api/v1/usage/daily', search: '?days=7&x=%20y',
    })
  })

  it.each([
    ['not under /api/v1', '/api/tasks'],
    ['the bare prefix', '/api/v1'],
    ['a sibling prefix', '/api/v10/x'],
    ['a dot segment', '/api/v1/notes/../../config'],
    ['an encoded dot segment', '/api/v1/notes/%2e%2e/config'],
    ['a doubly encoded dot segment', '/api/v1/notes/%252e%252e/config'],
    ['a doubled slash', '/api/v1//etc'],
    ['a backslash', '/api/v1/notes\\x'],
    ['a NUL', '/api/v1/notes\0x'],
    ['a fragment', '/api/v1/notes#x'],
    ['a line break', '/api/v1/notes\r\nX-Evil: 1'],
    ['a bad escape', '/api/v1/notes/%zz'],
    ['an empty string', ''],
    ['a number', 42],
    ['a very long path', `/api/v1/${'a'.repeat(5000)}`],
  ])('refuses %s', (_what, url) => {
    expect(parseForwardUrl(url)).toBeNull()
  })

  it('keeps Unicode in a note path (an accented letter and a CJK character, as escapes)', () => {
    const name = encodeURIComponent('Caf\u00e9 \u4e2d.md')
    expect(parseForwardUrl(`/api/v1/notes/content/${name}`)?.rel).toBe(`/notes/content/${name}`)
  })
})

describe('headers that cross', () => {
  it('a request carries only its content and cache headers, never a credential or what grants anything', () => {
    expect(forwardRequestHeaders({
      'Content-Type': 'application/json',
      accept: 'application/json',
      'if-none-match': '"abc"',
      authorization: 'Bearer secret',
      cookie: 'a=b',
      host: 'evil.example',
      'x-walnut-caller-host': 'devbox',
      'x-walnut-origin': '__local__',
      'x-forwarded-for': '1.2.3.4',
    })).toEqual({ 'content-type': 'application/json', accept: 'application/json', 'if-none-match': '"abc"' })
  })

  it.each([
    ['x-walnut-caller-sid', 'aaaaaaaa-1111-4111-8111-111111111111'], ['x-walnut-caller-unproven', '1'], ['x-walnut-caller-kind', 'automation'],
  ])('a caller that says it is not the person (%s) crosses as an automation, never by the session it names', (name, value) => {
    const crossed = forwardRequestHeaders({ [name]: value })
    expect(crossed).toEqual({ 'x-walnut-caller-kind': 'automation' })
    // The Mac picks again from what the companion sent: nothing is lost on the second pass.
    expect(forwardRequestHeaders(crossed)).toEqual(crossed)
    const onTheMac = (headers: Record<string, string>) => isPersonCaller({ headers: { ...headers, 'x-walnut-origin': 'remote-http', ...forwardProofHeader() }, socket: { remoteAddress: '127.0.0.1' } })
    expect(onTheMac(crossed)).toBe(false)
    expect(onTheMac(forwardRequestHeaders({ accept: 'application/json' }))).toBe(true)
  })

  it('a test window\'s marker crosses, so its writes are test objects on the Mac too', () => {
    expect(forwardRequestHeaders({ 'x-walnut-test-run': 'webdriver' })).toEqual({ 'x-walnut-test-run': 'webdriver' })
  })

  it('a browser under automation stays one on the Mac: its mark crosses, a headless agent string is named', () => {
    expect(forwardRequestHeaders({ 'x-walnut-automated': 'webdriver', accept: 'a' })).toEqual({ accept: 'a', 'x-walnut-automated': 'webdriver' })
    expect(forwardRequestHeaders({ 'user-agent': 'Mozilla/5.0 (X11; Linux x86_64) HeadlessChrome/142.0.0.0 Safari/537.36' })).toEqual({ 'x-walnut-automated': 'headless' })
    expect(forwardRequestHeaders({ 'user-agent': 'Mozilla/5.0 (Macintosh) Version/26.0 Safari/605.1.15' })).toEqual({})
  })

  it('a header value with a line break is dropped', () => {
    expect(forwardRequestHeaders({ accept: 'a\r\nx-walnut-origin: __local__' })).toEqual({})
  })

  it('a reply keeps content, cache and server-written Walnut headers, never framing or cookies', () => {
    expect(forwardResponseHeaders({
      'content-type': 'application/json; charset=utf-8',
      etag: '"v2"',
      'cache-control': 'no-store',
      'x-walnut-api': '1',
      'x-walnut-origin': 'remote-http',
      'set-cookie': 'a=b',
      'content-length': '12',
      'content-encoding': 'gzip',
      'transfer-encoding': 'chunked',
      connection: 'keep-alive',
    })).toEqual({
      'content-type': 'application/json; charset=utf-8', etag: '"v2"', 'cache-control': 'no-store', 'x-walnut-api': '1',
    })
  })
})

describe('what the companion does not keep (4f)', () => {
  it('a kept phone read of a copy names its kind and choice key; other reads and writes none', () => {
    expect(phoneCopyReadOf('GET', '/conversations')).toEqual({ kind: 'conversations', choice: 'conversations' })
    expect(phoneCopyReadOf('HEAD', '/conversations/c1/messages')).toEqual({ kind: 'conversation-bodies', choice: 'conversation_bodies' })
    expect(phoneCopyReadOf('POST', '/conversations/c1/messages')).toBeNull()
    expect(phoneCopyReadOf('GET', '/conversations/c1/stream')).toBeNull()
    expect(phoneCopyReadOf('GET', '/tasks')).toBeNull()
  })

  it.each([
    ['/api/ui-prefs', 'prefs'],
    ['/api/favorites', 'prefs'],
    ['/api/favorites/projects', 'prefs'],
    ['/api/stt/vocab', 'stt-vocab'],
    ['/api/agents/general/conversations', 'conversations'],
    ['/api/sessions/ask-walnut-launch', 'personas'],
    ['/api/chat/history', 'conversation-bodies'],
    ['/api/sessions/host-model-catalogs', 'model-catalogs'],
  ])('a console read of %s reads the %s copy', (p, kind) => {
    expect(consoleReadKindOf(p)).toBe(kind)
    expect(parseConsoleCopyCall('GET', `${p}?a=1`)).toEqual({ rel: p.slice('/api'.length), pathname: p, search: '?a=1' })
  })

  it('the notes, memory, skills and search reads are carried, with no kind of their own', () => {
    for (const p of ['/api/notes-v2', '/api/notes-v2/search', '/api/notes-v2/content/Acme/plan', '/api/memory/global', '/api/skills/acme-tool', '/api/search']) {
      expect([p, parseConsoleCopyCall('GET', `${p}?q=x`)?.pathname]).toEqual([p, p])
      expect(consoleReadKindOf(p)).toBeNull()
    }
  })

  it('the Hosts page\'s read of the main Walnut is carried; its checks, switches and setups are not', () => {
    expect(parseConsoleCopyCall('GET', '/api/leader-hosts')?.pathname).toBe('/api/leader-hosts')
    for (const [m, u] of [['POST', '/api/leader-hosts'], ['GET', '/api/leader-hosts/check'], ['POST', '/api/leader-hosts/check'], ['POST', '/api/leader-hosts/switch/start'], ['POST', '/api/leader-hosts/setup'], ['GET', '/api/leader-hostsx']]) {
      expect([m, u, parseConsoleCopyCall(m, u)]).toEqual([m, u, null])
    }
  })

  it('writes are carried only by their exact method, with no query', () => {
    expect(parseConsoleCopyCall('PUT', '/api/notes-v2/content/Acme/plan')?.rel).toBe('/notes-v2/content/Acme/plan')
    expect(parseConsoleCopyCall('PUT', '/api/memory/global')?.rel).toBe('/memory/global')
    expect(parseConsoleCopyCall('POST', '/api/notes-v2/content/Acme/plan')).toBeNull()
    expect(parseConsoleCopyCall('PUT', '/api/notes-v2/content/Acme/plan?x=1')).toBeNull()
    expect(parseConsoleCopyCall('PUT', '/api/ui-prefs')).toBeNull()
    expect(parseConsoleCopyCall('POST', '/api/search')).toBeNull()
  })

  it('anything else, or a path that only begins like one, is refused', () => {
    for (const [m, u] of [
      ['GET', '/api/config'], ['GET', '/api/searchx'], ['GET', '/api/ui-prefsx'], ['GET', '/api/tasks'],
      ['GET', '/api/notes-v2/content/../../config'], ['GET', '/api/notes-v2//list'], ['GET', '/api/memory\\x'],
      ['GET', '/api/v1/notes/search'], ['GET', ''], [1, '/api/search'],
    ] as Array<[unknown, string]>) {
      expect([m, u, parseConsoleCopyCall(m, u)]).toEqual([m, u, null])
    }
  })
})

describe('the rules match without regard to case, as Express routes do', () => {
  it('every rule the companion keeps or reads a copy for is written in lowercase', async () => {
    // The rules match the lowercased path (ruleKey), so an uppercase letter in a rule would
    // never match anything: a new rule written with one fails here instead of leaking quietly.
    const fsp = await import('node:fs/promises')
    const src = await fsp.readFile(new URL('../../../src/web/v1-forward/policy.ts', import.meta.url), 'utf8')
    const block = (name: string) => src.slice(src.indexOf(`const ${name}`), src.indexOf('\n]\n', src.indexOf(`const ${name}`)))
    for (const name of ['COMPANION_ROUTES', 'PHONE_COPY_READS']) {
      const rules = [...block(name).matchAll(/(?:re|unless): (\/\^[^\n]*?\/)[,\s]/g)].map((m) => m[1])
      expect(rules.length, name).toBeGreaterThan(1)
      for (const r of rules) expect([name, r, /[A-Z]/.test(r.replace(/\\[A-Za-z]/g, ''))]).toEqual([name, r, false])
    }
  })
})
