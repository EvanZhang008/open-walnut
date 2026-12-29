// One whole round of voice mode on the real page, step by step (harness.mjs --walk), for a person to
// watch (with --video) and for a file that says what each step did (<out>/walk.json):
//   the person says a sentence (transcribed, sent) -> the session's first sentence is said -> the answer is
//   read -> the person talks over it (it stops, their words are sent) -> its first sentence again ->
//   a later answer -> a lone "Stop." (it stops, nothing is sent; needs the stop word, --stt) -> the
//   engine is slow over a sentence and the person adds a few words meanwhile: the sentence is sent,
//   the words added wait in a line over the box, not sent, and its button puts them in the box.
// Real: the page, its microphone, the browser's echo cancelling, the talk-over rules, the stop word.
// Stand-ins, as in every take of the harness: the session (its replies are put in by hand), the words
// a take is transcribed to (the true words of the file played), the answer's voice (files), and the
// session's first sentences (FIRST_WORDS: put in by hand as every reply of it is).
import { guardBroken, pageTools } from './page-tools.mjs'
import { clockSpoiled } from './audio-clock.mjs'
import fs from 'node:fs'
import path from 'node:path'

const FIRST = { file: 'person-rms-p2.wav', text: 'Can you tell me which file you changed first and why you wanted to start with that one?', draft: 'Can you tell me which file you changed first and why you wanted to start with that one' }
const OVER = { file: 'voice-near.wav', text: 'Wait, stop for a second. I have a question about that.', draft: 'Wait, stop for a second. I have a question about that' }
const STOP = { file: 'person-rms-stop.wav', text: 'Stop.', draft: 'Stop' }
/** What the person adds while the engine is slow over a sentence (the file of OVER; heard aside, so by the pass that drafts). */
const ADDED = OVER
/** The session's first sentence after the first and after the second message; make-speech.sh makes their files (speech-texts.json). */
export const FIRST_WORDS = ['Okay, let me look at which file came first.', 'Let me look at that question.']
/** How far into an answer the person talks over it, and says the lone "Stop.". */
const OVER_AT_MS = 8000
const STOP_AT_MS = 6000
/** How long the engine takes over the sentence they add words to: longer than those words. */
const SLOW_TAKE_MS = 7000
/** A clip that comes within this long after the word began is a clip of the word. */
const STOP_READ_MS = 3500

/**
 * `h`: what harness.mjs lends: `setup()` (a page of the app with its stand-ins), `voice(level, phrase, file)`
 * (the room), `film(page)` (null with no --video), `bed` (the room's noise, null without --bed), `sleep`, `airQuiet`,
 * `load()` (the machine's load averages), `clock(page)` (audio-clock.mjs), and `app`, `session`, `answer`, `out`, `stopWord`, `deferred` (its clips are
 * only kept, to be read afterwards), `muted` (headphones).
 */
export async function walk(h) {
  await h.airQuiet()
  const load = h.load()
  // The room's noise (--bed) starts before the page, and so its microphone, exists.
  if (h.bed) await h.bed.start()
  const run = await h.setup()
  const page = run.page
  const p = pageTools(page)
  const clock = h.clock(page)
  const film = await h.film(page)
  const t0 = Date.now()
  const steps = []
  const step = (name, ok, more = {}) => {
    steps.push({ step: name, atMs: Date.now() - t0, ok, ...more })
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${String(Date.now() - t0).padStart(6)} ms  ${name}${Object.keys(more).length ? `  ${JSON.stringify(more)}` : ''}`)
    return ok
  }
  const logs = async () => { await Promise.allSettled(run.pending); return run.logs }
  /** Waits for a log line of the page after `since` that `test` takes. */
  const logLine = async (test, since, timeout) => {
    for (const end = Date.now() + timeout; Date.now() < end && !run.fatal; await h.sleep(100)) { const hit = (await logs()).find((l) => l.t >= since && test(l)); if (hit) return hit }
    return null
  }
  const spoke = async (text, timeout) => {
    for (const end = Date.now() + timeout; Date.now() < end && !run.fatal; await h.sleep(50)) { const hit = run.speaks.find((s) => s.text === text); if (hit) return hit }
    return null
  }
  const left = (l) => l.text.startsWith('[voice] speaking ->')
  /** When the room's file began to sound: only what the page does from then on is an answer to it. */
  const began = (v) => v.startEpoch ?? Number.MAX_SAFE_INTEGER
  /** The session has the message that was just sent: for the round's clock. */
  const delivered = async () => p.event('session:messages-delivered', { sessionId: h.session, messageIds: [(await p.ev('window.__voiceSendIds?.at(-1)')) ?? 'none'] })
  /**
   * A reply of the session: in its history (the chat shows it), then as the events voice mode reads aloud: its words as
   * they are written, and the turn's result. (A result alone, after words of the same turn were read, is taken for those
   * words and not read.) Null: its speech was never asked for.
   */
  const reply = async (text) => {
    const from = run.speaks.length
    run.messages.push({ role: 'assistant', text, timestamp: new Date().toISOString() })
    await p.event('session:text-delta', { sessionId: h.session, msgId: `walk-reply-${from}`, taskId: '', delta: text })
    await p.event('session:result', { sessionId: h.session, result: text })
    if (!(await p.reach('speaking', 20_000))) return null
    for (const end = Date.now() + 10_000; Date.now() < end && run.speaks.length <= from; await h.sleep(50));
    return run.speaks[from]?.t ?? null
  }
  const firstWords = async (name, asked, text, since) => {
    await delivered()
    // Both are in the session's history from here on, as a real one's are: an answer that came later would stand above them.
    run.messages.push({ role: 'user', text: asked, timestamp: new Date(since).toISOString() }, { role: 'assistant', text, timestamp: new Date().toISOString() })
    // Written before a tool call, as the voice hint asks: the call that begins lets a sentence this short go.
    const ev = { sessionId: h.session, msgId: `walk-first-${since}`, taskId: '' }
    await p.event('session:text-delta', { ...ev, delta: text })
    await p.event('session:tool-starting', ev)
    const said = await spoke(text, 10_000)
    if (!step(name, !!said, said ? { text, afterSentMs: said.t - since } : { why: (await logs()).filter((l) => l.t >= since && /^\[voice\]/.test(l.text)).map((l) => `${l.text} ${JSON.stringify(l.data ?? {})}`).join(' | ') || 'not said within 10 s' })) return false
    // Fetched is not said: the voice bar has to show `speaking` for it, and then leave it.
    const speaking = await p.until(`(window.__phases ?? []).some((x) => x.phase === 'speaking' && x.t >= ${since - 500})`, 5000)
    return step(`${name}: said to its end`, speaking && (await p.leave('speaking', 15_000)), { speaking, then: await p.phase() })
  }

  /** The set-up dialog a fresh Walnut greets with, over the page: "Not now", as a person would. It comes when its data has, so it is looked for a while. */
  const notNow = async (timeout) => {
    const button = `[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Not now')`
    if (await p.until(button, timeout)) await page.evaluate(`${button}?.click()`).catch(() => {})
  }

  /**
   * 5. The engine is slow over a sentence (a cold or busy one is), and the person adds a few words meanwhile, then
   * says no more: the sentence is sent, and the words added wait in a line over the box, not sent. "Add to draft"
   * puts them in the box.
   */
  const addsWordsUnsent = async (sentBefore) => {
    await h.airQuiet()
    await notNow(500)
    if (!step('voice mode listens again', await p.reach('listening', 15_000), { phase: await p.phase() })) return false
    run.say = FIRST
    run.slowTake = SLOW_TAKE_MS
    run.slowTakeAt = null
    let v = h.voice('near', 'flow', FIRST.file)
    await v.done
    // The engine has the sentence (the page shows it is being read): only now do they add to it.
    for (const end = Date.now() + 30_000; Date.now() < end && !run.slowTakeAt && !run.fatal; await h.sleep(50));
    if (!step('the person says a sentence, and the engine is slow over it', !!run.slowTakeAt && (await p.phase()) === 'transcribing', { said: FIRST.text, phase: await p.phase(), voiceError: v.error })) return false
    run.say = ADDED
    v = h.voice('near', 'halt', ADDED.file)
    await v.done
    const sent = await p.until(`(window.__voiceSends ?? []).length >= ${sentBefore + 1}`, SLOW_TAKE_MS + 20_000)
    if (!step('the sentence is sent once the engine is done', sent && (await p.sends()).length === sentBefore + 1, { sent: await p.sends(), addedAfterEngineBeganMs: began(v) - run.slowTakeAt, addedMs: v.ms, engineMs: SLOW_TAKE_MS, phase: await p.phase() })) return false
    const panel = `document.querySelector('.session-panel[data-session-id="${h.session}"]')`
    const line = `${panel}?.querySelector('[data-testid="voice-aside"]')`
    const told = await p.until(`${line}?.textContent.includes(${JSON.stringify(`Heard, not sent: "${ADDED.draft}"`)})`, 30_000)
    if (!step('the words they added wait in a line over the box, not sent', told && (await p.sends()).length === sentBefore + 1, { line: await p.ev(`${line}?.textContent ?? null`), sent: (await p.sends()).length, phase: await p.phase() })) return false
    // Long enough on the screen for the one who watches the video.
    await h.sleep(3000)
    await page.evaluate(`[...${line}.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Add to draft')?.click()`)
    const box = `${panel}?.querySelector('textarea')?.value`
    const inBox = await p.until(`(${box} ?? '').includes(${JSON.stringify(ADDED.draft)}) && !${line}`, 5000)
    const done = step('"Add to draft" puts them in the box, and they are still not sent', inBox && (await p.sends()).length === sentBefore + 1, { box: await p.ev(`${box} ?? null`), sent: (await p.sends()).length })
    await h.sleep(2000)
    // The box keeps what is in it for the next walk of this browser: an empty one, or that walk shows these words from its start.
    await page.evaluate(`(() => { const b = ${panel}?.querySelector('textarea'); if (!b) return; Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(b, ''); b.dispatchEvent(new Event('input', { bubbles: true })) })()`)
    await h.sleep(1000)
    return done
  }

  let ok = false
  /** From an answer's start to the person's sound over it: the time in which audio that falls behind the clock spoils what follows. */
  const spans = { over: null, stop: null }
  const go = async () => {
    await page.goto(`${h.app}/sessions?id=${h.session}`)
    const entry = `document.querySelector('.session-panel[data-session-id="${h.session}"] [data-testid="voice-talk-entry"]')`
    const ready = (await p.until('window.__capturedWs && window.__capturedWs.readyState === WebSocket.OPEN', 30_000)) && (await p.until('(window.__mockStreamSubscribed ?? 0) > 0', 15_000)) && (await p.until(`${entry} && !${entry}.disabled`, 30_000))
    await notNow(6000)
    await h.sleep(500)
    if (ready) await page.evaluate(`${entry}.click()`)
    if (!step('voice mode opens and listens', ready && (await p.reach('listening', 30_000)), { mic: (await p.ev('window.__mic?.[0]?.given')) ?? null })) return
    clock.start()
    await h.sleep(2000)

    // 1. The person says a sentence: transcribed and sent.
    run.say = FIRST
    let v = h.voice('near', 'flow', FIRST.file)
    await v.done
    const sent1 = (await p.reach('waiting', 30_000)) && (await p.sends()).length === 1
    run.firstSent = true
    if (!step('the person says a sentence: it is transcribed and sent', sent1, { said: FIRST.text, sent: await p.sends(), afterVoiceEndMs: Date.now() - (v.startEpoch + v.ms) })) return
    const sentAt1 = Date.now()

    // 2. The session's first sentence, then the answer.
    await firstWords('the session\'s first sentence is said', FIRST.text, FIRST_WORDS[0], sentAt1)
    await h.sleep(1200)
    const answerAt = await reply(h.answer)
    if (!step('the answer is read aloud', answerAt !== null, { phase: await p.phase() })) return

    // 3. The person talks over it: the answer stops, their words are sent.
    await h.sleep(Math.max(0, answerAt + OVER_AT_MS - Date.now()))
    run.say = OVER
    v = h.voice('near', 'halt', OVER.file)
    await v.done
    spans.over = [answerAt, v.startEpoch]
    // By the talk-over rules, or by the stop word's listener when it reads the sentence's "stop" first.
    const held = await logLine((l) => left(l) && ['barge-in', 'stop-word'].includes(l.data?.event), began(v), 10_000)
    step('the person talks over the answer: the reading stops', !!held, held ? { stoppedAfterVoiceStartMs: held.t - v.startEpoch, by: held.data?.event, intoAnswerMs: v.startEpoch - answerAt, echo: held.data?.echo ?? null } : { phase: await p.phase(), voiceError: v.error })
    const sent2 = (await p.until('(window.__voiceSends ?? []).length >= 2', 30_000)) && (await p.reach('waiting', 10_000))
    if (!step('their words are sent, and the rest of that answer is not read', sent2 && run.cuts > 0, { said: OVER.text, sent: await p.sends(), cuts: run.cuts, phase: await p.phase() })) return
    const sentAt2 = Date.now()

    // 4. A later answer, and a lone "Stop." over it: it stops, nothing is sent.
    await firstWords('its first sentence to the second message is said', OVER.text, FIRST_WORDS[1], sentAt2)
    await h.sleep(1200)
    const laterAt = await reply(`And one more thing. ${h.answer}`)
    if (!step('a later answer is read aloud', laterAt !== null, { phase: await p.phase() })) return
    if (!h.stopWord) {
      const done = await logLine((l) => left(l) && l.data?.event === 'speech-done', laterAt, 90_000)
      step('a lone "Stop." over it', false, { why: 'not tried: the stop word needs a speech engine (--stt)' })
      step('the later answer is read to its end instead', !!done, { phase: await p.phase() })
      await addsWordsUnsent(2)
      return
    }
    await h.sleep(Math.max(0, laterAt + STOP_AT_MS - Date.now()))
    run.say = STOP
    v = h.voice('near', 'stop', STOP.file)
    await v.done
    spans.stop = [laterAt, v.startEpoch]
    if (h.deferred) {
      // No engine reads here, so the page stops for nothing: what the listener cut around the word is kept, and read afterwards.
      await h.sleep(5000)
      const mine = run.stopClips.filter((c) => c.at >= v.startEpoch && c.at <= v.startEpoch + STOP_READ_MS)
      step('a lone "Stop." over it: the listener cuts a clip of it, to be read afterwards', mine.length > 0, { clips: mine.map((c) => c.n), afterVoiceStartMs: mine.map((c) => c.at - v.startEpoch), lagMs: ((await p.ev('window.__listenerClips')) ?? []).at(-1)?.lagMs ?? null, voiceError: v.error })
      ok = step('nothing is sent', (await p.sends()).length === 2, { sent: (await p.sends()).length, phase: await p.phase() })
      return
    }
    const heard = await logLine((l) => /a stop word was heard/.test(l.text), began(v), 20_000)
    // The reading stops by the stop word itself, or (headphones: the talk-over rule hears the word first) was held by its
    // sound and is let go by it. An answer that only came to its end did not stop.
    const stopped = heard ? (await logs()).find((l) => l.t >= began(v) && left(l) && ['stop-word', 'barge-in'].includes(l.data?.event)) ?? null : null
    step('a lone "Stop." over it: the reading stops', !!heard && !!stopped, heard
      ? { stoppedAfterVoiceStartMs: stopped ? stopped.t - v.startEpoch : null, by: stopped?.data?.event ?? null, stopWordReadAfterVoiceStartMs: heard.t - v.startEpoch, lagMs: heard.data?.lagMs ?? null, clips: run.stopClips.map((c) => c.text) }
      : { phase: await p.phase(), voiceError: v.error, clips: run.stopClips.map((c) => c.text), stopWordLogs: (await logs()).filter((l) => /stop word/.test(l.text)).map((l) => l.text) })
    await h.sleep(5000)
    const resumed = (await logs()).some((l) => heard && l.t > heard.t && /^\[voice\] (transcribing|listening) -> speaking/.test(l.text))
    ok = step('nothing is sent, and the answer stays stopped', !!heard && (await p.sends()).length === 2 && !resumed, { sent: (await p.sends()).length, phase: await p.phase(), resumed })
    ok = (await addsWordsUnsent(2)) && ok
  }
  await go().catch((e) => step('the walk broke off', false, { error: String(e?.stack ?? e).slice(0, 400) }))
  await h.sleep(2000)
  const video = film ? await film.stop().catch((e) => ({ error: String(e) })) : null
  const all = await logs()
  const startedAt = film?.startedAt ?? t0
  // What also voids a take: a text with no speech file, sound that missed the loop device, a clip nobody read.
  const guard = await p.ev('window.__loopGuard')
  // How far the audio fell behind the clock under each answer before the person's sound, and over the whole walk.
  await clock.stop()
  const lost = (span) => (span?.[1] ? clock.lost(span[0], span[1]) : null)
  const lostOver = lost(spans.over)?.ms ?? null, stopRead = lost(spans.stop), lostStop = stopRead?.ms ?? null
  const captureStop = spans.stop?.[1] ? clock.capture(spans.stop[0], spans.stop[1]) : null
  const whole = clock.lost()
  for (const s of steps) {
    if (s.step.startsWith('the person talks over the answer')) s.audioLostMs = lostOver
    if (s.step.startsWith('a lone "Stop." over it:')) s.audioLostMs = lostStop
  }
  // The clock's rule is the one of a take (audio-clock.mjs), for the later answer up to the lone "Stop."; a walk that never said it has no such span.
  const spoiled = run.fatal ?? guardBroken(guard, { muted: h.muted, pieces: run.speaks.length }) ?? (run.unreadClips ? `the speech engine did not read ${run.unreadClips} of the clips` : null)
    ?? (spans.stop?.[1] ? clockSpoiled(lostStop, captureStop) : null)
  const stepsOk = ok && steps.every((s) => s.ok)
  const out = {
    // `stepsOk`: every step did what it should; `ok`: that, in a walk that is a test at all (`spoiled` says why one is not).
    ok: stepsOk && !spoiled, stepsOk, spoiled, at: new Date(t0).toISOString(), load, loadAfter: h.load(), stopWord: h.stopWord, sttDeferred: !!h.deferred, headphones: h.muted, video,
    // When the lone "Stop." began (ms as the steps' times), for the one who reads the kept clips afterwards.
    loneStopAtMs: spans.stop?.[1] ? spans.stop[1] - startedAt : null,
    // Under the later answer before the lone "Stop." (what `spoiled` reads), and under the first before the person talked over it.
    audioLostMs: lostStop, audioLostTalkOverMs: lostOver, captureLostMs: captureStop?.droppedMs ?? null,
    // Over the whole walk, with each fall as [ms from the video's start, ms fallen]: one between two answers leaves the listener a stale delay.
    audioLostWalkMs: whole.ms, audioFalls: whole.falls.map((f) => [f.at - startedAt, f.ms]),
    // `span`: the later answer up to the lone "Stop." (ms as the steps' times); `read`: where the clock's samples began against its start and ended against its end.
    audioClock: { samples: whole.samples, span: spans.stop?.[1] ? spans.stop.map((t) => t - startedAt) : null, read: stopRead?.read ?? null, contexts: stopRead?.contexts ?? whole.contexts, capture: captureStop },
    // Times are milliseconds from the video's first frame (from the walk's start with no video).
    steps: steps.map((s) => ({ ...s, atMs: s.atMs + t0 - startedAt })),
    phases: ((await p.ev('window.__phases')) ?? []).map((x) => `${x.t - startedAt}:${x.phase}`),
    spoken: run.speaks.map((s) => ({ atMs: s.t - startedAt, ms: s.ms, text: s.text })),
    logs: all.map((l) => ({ atMs: l.t - startedAt, text: l.text, data: l.data })),
    sent: await p.sends(), cuts: run.cuts, transcribed: run.transcribed, stopClips: run.stopClips.map((c) => ({ atMs: c.at - startedAt, ms: c.ms, text: c.text, n: c.n })),
    // The clips the stop word's listener cut, with the delay it worked on (stop-probe.mjs).
    listenerClips: ((await p.ev('window.__listenerClips')) ?? []).map((c) => ({ atMs: c.t - startedAt, lagMs: c.lagMs, ms: c.ms, behindMs: c.behindMs })),
    listenerFalls: ((await p.ev('window.__listenerFalls')) ?? []).map((c) => ({ atMs: c.t - startedAt, behindMs: c.behindMs })),
    guard, unreadClips: run.unreadClips, errors: run.errors, fatal: run.fatal ?? null,
  }
  fs.writeFileSync(path.join(h.out, 'walk.json'), `${JSON.stringify(out, null, 1)}\n`)
  run.off()
  if (h.bed) await h.bed.stop().catch(() => {})
  return out
}
