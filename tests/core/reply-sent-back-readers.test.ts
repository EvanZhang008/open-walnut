/**
 * A reply the turn-end reply-language check sent back is taken out of the live chat
 * (src/core/sessions/reply-sent-back.ts): the stream buffer drops it, and `session:reply-sent-back`
 * tells every open chat to stop drawing it. 2026-12-02, CEO for the user: when the reply is held,
 * he sees nothing of it.
 *
 * Class guard: every source file that reads a session's live reply text (it names the
 * `session:text-delta` event) is listed here, as a chat that hides a sent-back reply and how, as no
 * chat with why, or as a surface not covered yet; a new one fails until it is placed.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = path.resolve(__dirname, '../..')
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8')

const READERS: Record<string, string> = {
  // Chats that hide it.
  'src/web/server.ts': 'live chat (web, Mac app): deltas go into the stream buffer, which drops a sent-back reply (dropSentBackReply); a late delta of it is neither kept nor sent to a browser',
  'web/src/hooks/useSessionStream.ts': 'live chat: its blocks are drawn through computeRenderFilter with sentBackMsgIds (SessionChatHistory)',
  'web/src/cache/session-cache.ts': 'live chat of a column not open yet: the same blocks and filter; it feeds the sent-back store (noteSentBack)',
  'web/src/components/org/card-stream.ts': 'a thread card\'s live words: reads the stream cache without what he never reads (stream/render-filter.ts neverReadBlocks, the chat\'s own rule: a sent-back or held reply among them), and reads again on session:reply-sent-back',
  'src/web/routes/quick-main-follow.ts': 'quick box: holds the reply (LiveReplyHold) and drops it on session:reply-sent-back; the words before it in the turn stay',
  // No chat.
  'src/core/event-bus.ts': 'no reader: the event name',
  'src/core/event-types.ts': 'no reader: the event type',
  'src/core/history-parse.ts': 'no reader: a comment on msgId',
  'src/providers/claude-code-session.ts': 'no reader: makes the event from the CLI stream',
  'src/providers/acp-session.ts': 'no reader: routes an ACP engine\'s events (it has no Stop hook)',
  'src/providers/acp-stream-normalizer.ts': 'no reader: makes the event from an ACP engine',
  'src/providers/session-server-client.ts': 'no reader: carries a host\'s event to the server',
  'src/session-server/sdk-session.ts': 'no reader: makes the event from the SDK session',
  'src/session-server/types.ts': 'no reader: the event type',
  'src/core/session-channel/event-classes.ts': 'no reader: the channel class',
  'src/core/session-channel/flow-merge.ts': 'no reader: merges flow records on the channel',
  'src/core/session-channel/stand-down-held.ts': 'no reader: a turn went on',
  'src/core/session-hooks/derive/session.ts': 'no chat: hook state',
  'src/core/sessions/caught-up.ts': 'no reader: the kinds a line read again after a restart never draws again',
  'src/core/subagents/on-host.ts': 'no chat: a subagent run\'s own answer',
  'src/core/ai/ai-agent.ts': 'no chat: an internal model call\'s answer',
  'web/src/api/ws.ts': 'no reader: the log suppression list',
  // Views that cannot take back what they showed or said: each holds a reply that does not read in the
  // user's language while it streams (lib/reply-language-live.ts LiveReplyHold), so a sent-back one never goes out.
  'src/web/session-event-sse.ts': 'the phone\'s session stream (and the companion\'s, through it): holds the reply (LiveReplyHold), drops it on session:reply-sent-back',
  'src/core/session-channel/companion-listener.ts': 'the companion\'s phone stream: says a host\'s events through session-event-sse.ts, which holds the reply',
  'src/web/routes/lane-turn-sse.ts': 'the phone\'s lane chat frames: holds the reply (LiveReplyHold), drops it on session:reply-sent-back',
  'src/web/routes/api-v1.ts': 'no reader: a comment on the phone\'s lane chat frames (lane-turn-sse.ts)',
  'src/web/routes/chat.ts': 'the old chat relay a stale bundle calls: holds the reply (LiveReplyHold), drops it on session:reply-sent-back',
  'web/src/hooks/useVoiceConversation.ts': 'a voice conversation: voice-answer.ts holds the reply before it is said (LiveReplyHold), drops it on session:reply-sent-back',
}

function walk(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) { if (e.name !== 'node_modules') walk(p, out) }
    else if (/\.(ts|tsx)$/.test(e.name)) out.push(p)
  }
  return out
}

describe('every reader of a live reply is placed for a sent-back reply (guard)', () => {
  it('lists each file that names session:text-delta, a new one included', () => {
    const files = [...walk(path.join(ROOT, 'src')), ...walk(path.join(ROOT, 'web/src'))]
      .filter((f) => /SESSION_TEXT_DELTA|['"`]session:text-delta['"`]/.test(fs.readFileSync(f, 'utf8')))
      .map((f) => path.relative(ROOT, f).split(path.sep).join('/'))
      .sort()
    expect(files, 'a new reader of live reply text: hide a sent-back reply (session:reply-sent-back) if it draws a chat, then list it').toEqual(Object.keys(READERS).sort())
  })

  // Review 2026-12-02: the companion's bridge sent a host's deltas to the phone as they came, and the
  // scan above never saw it (it names no session:text-delta). Every source of the phone's text-delta
  // frames holds them, or relays frames a hold already let go.
  it('every file that sends the phone text-delta frames holds them (guard)', () => {
    const SENDERS: Record<string, string> = {
      'src/web/session-event-sse.ts': 'holds (LiveReplyHold)',
      'src/web/routes/lane-turn-sse.ts': 'holds (LiveReplyHold)',
      'src/web/ws/bridge-registry.ts': 'holds (LiveReplyHold): a host\'s session streamed straight to the companion',
      'src/web/routes/chat-turn-relay.ts': 'relays the primary\'s lane frames (lane-turn-sse.ts), already held',
      'src/web/routes/api-v1.ts': 'no sender: a comment on the lane frames (lane-turn-sse.ts)',
    }
    const files = walk(path.join(ROOT, 'src'))
      .filter((f) => /['"`]text-delta['"`]/.test(fs.readFileSync(f, 'utf8')) && /\bemit\w*\(/.test(fs.readFileSync(f, 'utf8')))
      .map((f) => path.relative(ROOT, f).split(path.sep).join('/'))
      .sort()
    expect(files, 'a new sender of phone text-delta frames: hold them (LiveReplyHold), then list it').toEqual(Object.keys(SENDERS).sort())
    for (const [f, how] of Object.entries(SENDERS)) if (how.startsWith('holds')) {
      expect(read(f), f).toMatch(/new LiveReplyHold\((?:threadListHiddenNow)?\)/)
      expect(read(f), f).toMatch(/\.toolStarts\(liveHoldScript\(\)\)/)
    }
  })

  it('every render filter call in the web chat passes the sent-back ids', () => {
    const calls = walk(path.join(ROOT, 'web/src'))
      .filter((f) => !f.endsWith(path.join('stream', 'render-filter.ts')))
      .flatMap((f) => [...fs.readFileSync(f, 'utf8').matchAll(/computeRenderFilter\(\{[^}]*\}/g)].map((m) => ({ f, call: m[0] })))
    expect(calls.length).toBeGreaterThan(0)
    for (const { f, call } of calls) expect(call, path.relative(ROOT, f)).toMatch(/sentBackMsgIds/)
  })

  it('each chat that hides it names its step', () => {
    // A late delta of a held reply reaches neither the buffer nor a browser.
    expect(read('src/web/server.ts')).toMatch(/!sessionStreamBuffer\.isSentBack\(sessionId, msgId, parentToolUseId\)\) \{\n\s*sessionStreamBuffer\.appendTextDelta\(/)
    expect(read('src/web/session-stream-buffer.ts')).toMatch(/if \(this\.isSentBack\(sessionId, msgId\)\) return/)
    expect(read('web/src/cache/session-cache.ts')).toMatch(/onSessionEvent\('session:reply-sent-back', noteSentBack\)/)
    expect(read('src/web/routes/quick-main-follow.ts')).toMatch(/case EventNames\.SESSION_REPLY_SENT_BACK/)
    // Both holds of the Stop route (the first and the `again` one) take the reply out.
    // Each takes only the reply the Stop call was about (read before its checks ran).
    // The first stop's hold is the language one, the threads reminder's (sessions/reminder-quiet.ts) or the thread list's (sessions/thread-list-stop.ts).
    expect(read('src/web/routes/api-v1.ts').match(/if \(language && sid\) await sendReplyBackLive\(sid, candidate\)/g)).toHaveLength(1)
    expect(read('src/web/routes/api-v1.ts').match(/if \(\(language \|\| quiet \|\| list\) && sid\) await sendReplyBackLive\(sid, candidate, /g)).toHaveLength(1)
    expect(read('src/web/routes/api-v1.ts')).toContain('const candidate = await heldReplyCandidate(sid)')
    // The views that cannot take a word back hold the reply and drop it when it is sent back.
    for (const f of ['src/web/session-event-sse.ts', 'src/web/routes/lane-turn-sse.ts', 'src/web/routes/chat.ts', 'src/web/routes/quick-main-follow.ts', 'web/src/voice/voice-answer.ts']) {
      expect(read(f), f).toMatch(/new LiveReplyHold\((?:threadListHiddenNow)?\)/)
      expect(read(f), f).toMatch(/\.sentBack\(/)
    }
    // 2026-12-02: a progress line in another language (words a tool call follows) never goes out either:
    // each of these views lets held words go before a tool through toolStarts, never a bare flush.
    for (const f of ['src/web/session-event-sse.ts', 'src/web/routes/lane-turn-sse.ts', 'src/web/routes/chat.ts', 'src/web/routes/quick-main-follow.ts', 'web/src/voice/voice-answer.ts']) {
      expect(read(f), f).toMatch(/\.toolStarts\((?:liveHoldScript|replyHoldScript)\(\)\)/)
    }
    // The phone's attach snapshot, transcript and chat rows leave such lines out too.
    expect(read('src/web/session-event-sse.ts')).toContain('offLanguageStepIndices(snapshot.blocks, script)')
    // Each shows translated when its translation is kept (core/sessions/step-translate.ts), else not at all.
    expect(read('src/web/routes/api-v1.ts')).toContain('withoutOffLanguageStepRows(typed, script, (t) => got.get(t) ?? translatedStep(t))')
    expect(read('src/web/routes/api-v1.ts')).toContain('for (const row of withoutOffLanguageStepRows(rows, script, translatedStep))')
    expect(read('src/web/routes/api-v1.ts')).toContain("stepMissesScript(said, liveHoldScript())")
    expect(read('web/src/voice/voice-answer.ts')).toContain('this.releaseHeld(this.turn, true)')
    // A subagent's lane (the one renderer of a lane, live and saved) leaves them out too.
    expect(read('web/src/components/sessions/LaneTimeline.tsx')).toContain('laneHistoryParts(withoutSentBackRows(messages as SessionHistoryMessage[], NO_IDS, holdScript))')
    // An agent's history read (task_history) keeps them: a review of the night's progress lines reads them there.
    expect(read('src/web/routes/api-v1.ts')).toContain("if (!Array.isArray(rows) || !script || req.get('x-walnut-caller-sid')) { send(body, rich, pageable); return }")
    // The web chat and a lane draw them translated once here (stream/step-translate.ts).
    expect(read('web/src/components/sessions/SessionChatHistory.tsx')).toContain('withTranslatedSteps(streamBlocks, holdScript)')
    expect(read('web/src/stream/sent-back.ts')).toContain("stepTranslation(r.text!) ?? ''")
    expect(read('web/src/hooks/useVoiceConversation.ts')).toContain("useEvent('session:reply-sent-back', (data) => answer().onSentBack(data))")
    // The live chat draws no held tail either, nor its history row (stream/sent-back.ts heldTail).
    expect(read('web/src/components/sessions/SessionChatHistory.tsx')).toContain('withNeverRead(frozenHiddenBlocks, blocks, { sentBackMsgIds, held })')
    expect(read('web/src/components/sessions/SessionChatHistory.tsx')).toContain('withoutSentBackRows(splitTaggedReplies(loadedMessages), unshownReplyIds, holdScript)')
    // An older page's window that ends on a sent-back reply reads through its note (history-window-sent-back.ts).
    expect(read('src/core/session-history.ts')).toContain('ahead.sentBackLookahead(next)')
    // A history read between the reply and its note draws no row of it either.
  })
})
