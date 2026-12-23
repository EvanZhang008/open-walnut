// Injected into the app's page before any of its scripts (Page.addScriptToEvaluateOnNewDocument).
// The rule it enforces: this page makes no sound on a real speaker and opens no real microphone.
// Every sound goes to the one virtual loop device, found by its label; anything that cannot be
// put there stays silent. Nothing here may be removed or loosened by a harness.
(() => {
  // The device's label or a part of it (VOICE_LOOP_DEVICE), set by a script injected before this one.
  // With none, nothing matches: every sound stays silent and every microphone is refused.
  const NAME = String(window.__loopDevice ?? '').trim().toLowerCase()
  const LOOP = { test: (label) => NAME !== '' && String(label).toLowerCase().includes(NAME) }
  const md = navigator.mediaDevices
  const enumerate = md.enumerateDevices.bind(md)
  const find = async (kind) => {
    const all = await enumerate()
    const d = all.find((x) => x.kind === kind && LOOP.test(x.label) && x.deviceId !== 'default' && x.deviceId !== 'communications')
    if (!d) throw new Error(`[loop] no ${kind} labelled as the loop device`)
    return d.deviceId
  }
  const guard = (window.__loopGuard = { contexts: 0, onLoop: 0, failed: 0, mics: 0, refusedMics: 0, speech: 0, media: 0, errors: [] })

  // Output: a context starts with no output device at all, then moves to the loop device. One the
  // page itself asked to be silent (`sinkId: { type: 'none' }`) stays silent. The page cannot move it.
  const Orig = window.AudioContext
  class LoopContext extends Orig {
    constructor(opts = {}) {
      // `window.__loopSpeakerMuted` (set by a script injected before this one): the person wears
      // headphones, so nothing the page plays reaches the mic: every context stays silent.
      const silent = window.__loopSpeakerMuted === true || (typeof opts.sinkId === 'object' && opts.sinkId?.type === 'none')
      super({ ...opts, sinkId: { type: 'none' } })
      guard.contexts++
      this.__onLoop = silent ? Promise.resolve(false) : find('audiooutput')
        .then((id) => Orig.prototype.setSinkId.call(this, id).then(() => { guard.onLoop++; return true }))
        .catch((e) => { guard.failed++; guard.errors.push(String(e)); return false })
    }
    setSinkId() { return Promise.resolve() }
  }
  window.AudioContext = LoopContext
  window.webkitAudioContext = LoopContext

  // Media elements (a chime, a video): muted, always.
  const play = HTMLMediaElement.prototype.play
  HTMLMediaElement.prototype.play = function () { guard.media++; this.muted = true; this.volume = 0; return play.call(this) }

  // The device's own voice speaks through the system's default output: never. The utterance is
  // told it failed, so the page goes on.
  if (window.speechSynthesis) {
    window.speechSynthesis.speak = (u) => { guard.speech++; setTimeout(() => u?.dispatchEvent?.(new Event('error')), 0) }
  }

  // Input: only the loop device, whatever the page asks for; a stream from anything else is closed.
  const gum = md.getUserMedia.bind(md)
  md.getUserMedia = async (c) => {
    if (!c?.audio || c.video) { guard.refusedMics++; throw new DOMException('[loop] only an audio stream from the loop device', 'NotAllowedError') }
    const id = await find('audioinput')
    const s = await gum({ audio: { ...(typeof c.audio === 'object' ? c.audio : {}), deviceId: { exact: id } } })
    const label = s.getAudioTracks()[0]?.label ?? ''
    if (!LOOP.test(label)) { s.getTracks().forEach((t) => t.stop()); guard.refusedMics++; throw new DOMException(`[loop] not the loop device: ${label}`, 'NotAllowedError') }
    guard.mics++
    return s
  }
  if (md.getDisplayMedia) md.getDisplayMedia = async () => { throw new DOMException('[loop] no screen capture', 'NotAllowedError') }
})()
