/**
 * No sound from a browser or a Simulator that a test or an agent drives (2026-11-08: a
 * Playwright WebKit run on someone else's Mac, with a person at it, woke its built-in
 * speaker at every first click of a page, through the reminder chime's audio unlock).
 *
 *   - the page silencer mutes media, routes Web Audio to the speakers through a gain of
 *     zero and speaks at volume zero, only under automation, in the page and as the
 *     source a frame runs;
 *   - the chime never opens the audio device under automation;
 *   - ratchets: every sound API in the web app and the plugins this repository ships, and every
 *     sandboxed frame, is listed with how it stays silent, so a new one fails here until it does;
 *   - every Chromium project of the Playwright config mutes itself;
 *   - the iOS app's web view silencer behaves like the web one (the iOS app's own sound
 *     sites: tests/ios/audio-silence-sites.test.ts).
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { execFileSync } from 'node:child_process';
import { silenceAutomatedAudio, AUTOMATION_SILENCE_JS } from '../../web/src/utils/automation-silence';
import { PW_SILENCE_JS, pwSilenceDir, pwSilencePreloadSource, pwSilenceSessionEnv, withPwSilenceBunOptions, withPwSilenceNodeOptions } from '../../src/providers/pw-silence-core';

const ROOT = path.resolve(__dirname, '../..');
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

/**
 * A small stand-in for a browser realm: just the classes the silencer touches. `sink` makes
 * its AudioContext one that can run without an output device (Chromium's setSinkId).
 */
function fakeRealm(webdriver: boolean, { sink = false } = {}) {
  const connections: Array<[unknown, unknown]> = [];
  class AudioNode {
    context: unknown;
    constructor(ctx: unknown) { this.context = ctx; }
    connect(target: unknown) { connections.push([this, target]); return target; }
  }
  class AudioDestinationNode extends AudioNode {}
  class GainNode extends AudioNode { gain = { value: 1 }; }
  class BaseContext {
    destination: AudioDestinationNode;
    options: Record<string, unknown> | undefined;
    constructor(options?: Record<string, unknown>) { this.options = options; this.destination = new AudioDestinationNode(this); }
    createGain() { return new GainNode(this); }
    createOscillator() { return new AudioNode(this); }
  }
  class AudioContext extends BaseContext {}
  const sinkMoves: unknown[] = [];
  if (sink) (AudioContext.prototype as unknown as { setSinkId: (id: unknown) => Promise<void> }).setSinkId = (id) => { sinkMoves.push(id); return Promise.resolve(); };
  class OfflineAudioContext extends BaseContext {}
  class HTMLMediaElement {
    private m = false;
    private a = false;
    played = 0;
    paused = true;
    own: Record<string, (e: unknown) => void> = {};
    get muted() { return this.m; }
    set muted(v: boolean) { this.m = v; }
    get autoplay() { return this.a; }
    set autoplay(v: boolean) { this.a = v; }
    play() { this.played++; this.paused = false; return Promise.resolve(); }
    pause() { this.paused = true; }
    addEventListener(t: string, f: (e: unknown) => void) { this.own[t] = f; }
    /** What the browser does on its own: autoplay starts it, with no play() call. */
    autoplayNow() { if (!this.a) return; this.paused = false; this.own.play?.({ type: 'play', target: this }); }
  }
  for (const k of ['muted', 'autoplay']) {
    Object.defineProperty(HTMLMediaElement.prototype, k, { ...Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, k), enumerable: true });
  }
  class Audio extends HTMLMediaElement { constructor(public src?: string) { super(); } }
  const spoken: Array<{ volume: number }> = [];
  class SpeechSynthesis { speak(u: { volume: number }) { spoken.push(u); } }
  const listeners: Record<string, (e: unknown) => void> = {};
  const document = { addEventListener: (t: string, f: (e: unknown) => void) => { listeners[t] = f; } };
  const realm = {
    navigator: { webdriver }, document, Promise,
    AudioNode, AudioDestinationNode, AudioContext, OfflineAudioContext, HTMLMediaElement, Audio, SpeechSynthesis,
  } as Record<string, unknown>;
  return { realm, connections, spoken, listeners, sinkMoves, AudioContext, OfflineAudioContext, HTMLMediaElement, SpeechSynthesis };
}

type Realm = ReturnType<typeof fakeRealm>;
const tried = (f: Realm) => f.realm.__walnutAudio as { contexts: number; blocked: number; plays: number; speech: number };

/** Nothing reaches an audio device: no media plays, no context gets an output, no speech. */
async function checkSilenced(f: Realm) {
  const el = new f.HTMLMediaElement();
  el.muted = false;
  const started = (el.play() as Promise<unknown>).then(() => 'played', (e: Error) => e.message);
  expect(await started).toBe('No audio in a test run');
  expect(el.played, 'the native play never runs').toBe(0);
  expect(el.muted).toBe(true);
  el.muted = false;
  expect(el.muted).toBe(true);
  // An autoplay element is muted as it starts loading and paused as it starts playing.
  const auto = new f.HTMLMediaElement();
  f.listeners.loadstart?.({ type: 'loadstart', target: auto });
  expect(auto.muted).toBe(true);
  auto.paused = false;
  f.listeners.play?.({ type: 'play', target: auto });
  expect(auto.paused).toBe(true);
  // The browser's own controls unmute it without the setter: its volumechange mutes it again.
  (auto as unknown as { m: boolean }).m = false;
  expect(f.listeners.volumechange, 'a volumechange listener').toBeTypeOf('function');
  f.listeners.volumechange({ type: 'volumechange', target: auto });
  expect(auto.muted).toBe(true);
  expect(tried(f).plays).toBe(2);
  // A detached `new Audio()` sends the document nothing: it is guarded where it is made, and
  // the browser's own autoplay of it is paused by its own listener.
  const A = f.realm.Audio as new (src?: string) => InstanceType<typeof f.HTMLMediaElement>;
  const detached = new A('tone.wav');
  expect(detached).toBeInstanceOf(f.HTMLMediaElement);
  expect(detached.muted).toBe(true);
  detached.autoplay = true;
  expect(detached.autoplay, 'autoplay stays off').toBe(false);
  (detached as unknown as { a: boolean }).a = true;   // a parser set the attribute
  detached.autoplayNow();
  expect(detached.paused).toBe(true);
  expect(tried(f).plays).toBe(3);

  // An offline context renders into a buffer: left alone.
  const off = new f.OfflineAudioContext();
  const o2 = off.createOscillator();
  o2.connect(off.destination);
  expect(f.connections).toContainEqual([o2, off.destination]);

  new f.SpeechSynthesis().speak({ volume: 1 });
  expect(f.spoken, 'speech is never spoken').toHaveLength(0);
  expect(tried(f).speech).toBe(1);
}

/** Where the engine has no way to run a context without a device, making one fails. */
function checkNoContext(f: Realm) {
  const Ctor = f.realm.AudioContext as new () => unknown;
  expect(() => new Ctor()).toThrow('No audio in a test run');
  expect(tried(f)).toMatchObject({ contexts: 1, blocked: 1 });
}

/** Where it has (Chromium), every context is made without a device and stays so. */
async function checkDevicelessContext(f: Realm) {
  const Ctor = f.realm.AudioContext as new (o?: Record<string, unknown>) => InstanceType<typeof f.AudioContext>;
  const ctx = new Ctor({ latencyHint: 'interactive' });
  expect(ctx).toBeInstanceOf(f.AudioContext);
  expect(ctx).toBeInstanceOf(Ctor);
  expect(ctx.options).toEqual({ latencyHint: 'interactive', sinkId: { type: 'none' } });
  await (ctx as unknown as { setSinkId: (id: string) => Promise<void> }).setSinkId('');
  expect(f.sinkMoves, 'never moved onto a device').toEqual([]);
  expect(tried(f)).toMatchObject({ contexts: 1, blocked: 0 });
  // Wired to its destination, it still goes through a gain of zero.
  const osc = ctx.createOscillator();
  expect(osc.connect(ctx.destination)).toBe(ctx.destination);
  const toDest = f.connections.filter(([, to]) => to === ctx.destination);
  expect(toDest).toHaveLength(1);
  const gain = toDest[0][0] as { gain: { value: number } };
  expect(gain).not.toBe(osc);
  expect(gain.gain.value).toBe(0);
  expect(f.connections).toContainEqual([osc, gain]);
}

/** Every copy of the silencer, run on its own in a realm, against every check. */
async function checkAll(run: (f: Realm) => void) {
  const a = fakeRealm(true); run(a); await checkSilenced(a); checkNoContext(a);
  const b = fakeRealm(true, { sink: true }); run(b); await checkDevicelessContext(b);
}

describe('the page silencer', () => {
  it('opens no audio output under automation: no media, no context with a device, no speech', async () => {
    await checkAll((f) => silenceAutomatedAudio(f.realm));
  });

  it('leaves a person\'s browser alone', () => {
    const f = fakeRealm(false);
    const play = f.HTMLMediaElement.prototype.play;
    silenceAutomatedAudio(f.realm);
    expect(f.HTMLMediaElement.prototype.play).toBe(play);
    const el = new f.HTMLMediaElement();
    void el.play();
    expect(el.muted).toBe(false);
    expect(el.played).toBe(1);
    expect(f.realm.AudioContext).toBe(f.AudioContext);
    expect(f.realm.__walnutAudio).toBeUndefined();
  });

  it('installs once', () => {
    const f = fakeRealm(true);
    silenceAutomatedAudio(f.realm);
    const play = f.HTMLMediaElement.prototype.play;
    silenceAutomatedAudio(f.realm);
    expect(f.HTMLMediaElement.prototype.play).toBe(play);
  });

  it('runs as a frame\'s source on its own, with nothing from this module', async () => {
    await checkAll((f) => vm.runInNewContext(AUTOMATION_SILENCE_JS, f.realm));
  });

  it('every run a Mac\'s runner starts gets the same rules, whatever branch it builds', async () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const preload = require('../e2e/browser/pw-silence-preload.cjs') as { SILENCE_JS: string; install: (core: unknown) => boolean; isPlaywrightCore: (r: string) => boolean };
    await checkAll((f) => vm.runInNewContext(preload.SILENCE_JS, f.realm));
    const person = fakeRealm(false);
    vm.runInNewContext(preload.SILENCE_JS, person.realm);
    expect(person.realm.__walnutSilent, 'a person\'s browser is untouched').toBeUndefined();
    // It hands every new browser context that script, through the runner's instrumentation.
    const listeners: Array<{ runAfterCreateBrowserContext: (c: unknown) => Promise<void> }> = [];
    const core = { _instrumentation: { addListener: (l: (typeof listeners)[number]) => listeners.push(l) } };
    expect(preload.install(core)).toBe(true);
    expect(preload.install(core), 'once per Playwright library').toBe(false);
    expect(listeners).toHaveLength(1);
    // It acts on the library's own files as they load, whatever loads them, and on nothing else.
    for (const f of ['/x/node_modules/playwright-core/index.js', 'C:\\x\\node_modules\\playwright-core\\lib\\inprocess.js', '/h/.bun/install/cache/playwright-core@1.58.2@@@1/lib/inprocess.js']) expect(preload.isPlaywrightCore(f), f).toBe(true);
    for (const f of ['/x/node_modules/playwright/index.js', '/x/node_modules/playwright-core/lib/utils/index.js', '/x/my-playwright-core/index.js', 'playwright-core']) expect(preload.isPlaywrightCore(f), f).toBe(false);
    const added: string[] = [];
    await listeners[0].runAfterCreateBrowserContext({ addInitScript: async (x: { content: string }) => { added.push(x.content); } });
    expect(added).toEqual([preload.SILENCE_JS]);
    // The iOS web views run the very same text, with no gate.
    const swift = /static let webScript = #"([\s\S]*?)"#/.exec(read('ios-native/Walnut/Core/AudioSilence.swift'))?.[1];
    expect(preload.SILENCE_JS).toContain(swift!);
    expect(swift).toBe(PW_SILENCE_JS);
    // The committed copy is the generated one (scripts/pw-silence-preload.ts writes it).
    expect(read('tests/e2e/browser/pw-silence-preload.cjs')).toBe(pwSilencePreloadSource());
  });

  it('a session\'s NODE_OPTIONS gets the preload first, once, and keeps what it had', () => {
    const f = '/state/pw-silence/pw-silence-preload.cjs';
    expect(withPwSilenceNodeOptions(undefined, f)).toBe(`--require "${f}"`);
    expect(withPwSilenceNodeOptions('  ', f)).toBe(`--require "${f}"`);
    expect(withPwSilenceNodeOptions('--max-old-space-size=8192', f)).toBe(`--require "${f}" --max-old-space-size=8192`);
    const once = withPwSilenceNodeOptions('--inspect', f);
    expect(withPwSilenceNodeOptions(once, f), 'never twice').toBe(once);
    // Another copy (a temp one that may be gone, an older one, later in the line) gives way to this one, first.
    expect(withPwSilenceNodeOptions('--inspect --require "/tmp/run 1/pw-silence-preload.cjs" -r /old/pw-silence-preload.cjs --require=/o/pw-silence-preload.cjs --no-warnings', f))
      .toBe(`--require "${f}" --inspect --no-warnings`);
    expect(withPwSilenceNodeOptions('--require "/x/other-preload.cjs"', f), 'a preload of the user\'s own stays').toBe(`--require "${f}" --require "/x/other-preload.cjs"`);
    // Every other option is kept as written, quotes and spaces inside them included.
    expect(withPwSilenceNodeOptions('--require "/My  Tools/custom.cjs"   --title="a  b"', f)).toBe(`--require "${f}" --require "/My  Tools/custom.cjs" --title="a  b"`);
    expect(withPwSilenceNodeOptions('-r /x/pw-silence-preload.cjs.backup --require "/x/pw-silence-preload.cjs-old"', f), 'only that exact file name')
      .toBe(`--require "${f}" -r /x/pw-silence-preload.cjs.backup --require "/x/pw-silence-preload.cjs-old"`);
    expect(withPwSilenceNodeOptions('--require "/a \\"q\\"/pw-silence-preload.cjs" --inspect', f), 'an escaped quote is read as Node reads it').toBe(`--require "${f}" --inspect`);
    // Bun reads BUN_OPTIONS, split on spaces, no quotes.
    expect(withPwSilenceBunOptions(undefined, f)).toBe(`--preload=${f}`);
    expect(withPwSilenceBunOptions('--smol --preload /old/pw-silence-preload.cjs --preload=/t/pw-silence-preload.cjs -r ./mine.ts', f)).toBe(`--preload=${f} --smol -r ./mine.ts`);
    expect(withPwSilenceBunOptions('--smol', '/home/a b/pw-silence-preload.cjs'), 'Bun cannot carry a space').toBe('--smol');
    expect(pwSilenceSessionEnv('--inspect', undefined, null)).toEqual({ NODE_OPTIONS: '--inspect', BUN_OPTIONS: undefined });
    // No file (off, unwritable) or a path the quoting cannot carry: unchanged, never a broken --require.
    expect(withPwSilenceNodeOptions('--inspect', null)).toBe('--inspect');
    expect(withPwSilenceNodeOptions(undefined, '/a"b/pw-silence-preload.cjs')).toBeUndefined();
    expect(withPwSilenceNodeOptions('--inspect', '/st\\ate/pw-silence-preload.cjs'), 'Node unescapes a backslash in quotes').toBe('--inspect');
    expect(pwSilenceDir('/home/u/.local/state/open-walnut/tasks')).toBe('/home/u/.local/state/open-walnut/pw-silence');
  });

  it('every Walnut-built frame runs it before any script of its content', async () => {
    const { wrapBoardHtml } = await import('../../web/src/components/board/board-model');
    const board = wrapBoardHtml('<p>x</p><script>new AudioContext()</script>', '/*runtime*/', '');
    expect(board.indexOf(AUTOMATION_SILENCE_JS)).toBeGreaterThan(-1);
    expect(board.indexOf(AUTOMATION_SILENCE_JS)).toBeLessThan(board.indexOf('new AudioContext'));
    const { islandRuntimeScript } = await import('../../web/src/components/chat/island-runtime');
    expect(islandRuntimeScript('k', {}, 'n')).toContain(AUTOMATION_SILENCE_JS);
    // The Files preview's documents, served with the bridge in their head.
    const { withPreviewBridge } = await import('../../src/web/preview-bridge');
    const doc = withPreviewBridge('<html><head><script>new Audio("a.mp3").play()</script></head></html>');
    expect(doc.indexOf(AUTOMATION_SILENCE_JS)).toBeGreaterThan(-1);
    expect(doc.indexOf(AUTOMATION_SILENCE_JS)).toBeLessThan(doc.indexOf('new Audio'));
  });
});

describe('the WebKit voice specs, the one place a test browser may make an AudioContext', () => {
  // Their synthetic microphone and the app's meter need one; nothing they make reaches a
  // destination but through a gain of zero, and no media or speech plays. A new spec that
  // claims the exemption fails here until it is listed, with why. The mark is written once,
  // as VOICE_TEST_UA_MARK in webkit-recorder.ts, and a spec claims it by using that (or VOICE_TEST_USER_AGENT, built from it).
  const VOICE_TEST_SPECS: Record<string, string> = {
    'tests/e2e/browser/box-dictation-typing.webkit.spec.ts': 'a word typed in a plain box while a take\'s words land stays whole, from a synthetic mic',
    'tests/e2e/browser/dictation-typing.webkit.spec.ts': 'a word typed while a take\'s words land stays whole, from a synthetic mic',
    'tests/e2e/browser/drawing-narration-layout.webkit.spec.ts': 'the walkthrough pill keeps its place in WebKit, from a synthetic mic',
    'tests/e2e/browser/mic-press-first-frame.webkit.spec.ts': 'the press on the mic draws before the microphone is asked for, from a synthetic mic',
    'tests/e2e/browser/mic-stall.webkit.spec.ts': 'the mic warning in WebKit, from a synthetic mic',
    'tests/e2e/browser/mic-typing-caret.webkit.spec.ts': 'typing goes on after a take that ended without words, from a synthetic mic',
    'tests/e2e/browser/quick-bar-voice.webkit.spec.ts': 'the quick bar closed mid-take in WebKit, from a synthetic mic',
    'tests/e2e/browser/send-waits-for-dictation.webkit.spec.ts': 'send waits for dictation, from a synthetic mic',
    'tests/e2e/browser/session-voice-selection.webkit.spec.ts': 'the quote pill hold while dictating, from a synthetic mic',
    'tests/e2e/browser/stt-failure-recovery.webkit.spec.ts': 'dictation failures in WebKit, from a synthetic mic',
    'tests/e2e/browser/stt-final-whole-clip.webkit.spec.ts': 'the final transcript of a whole clip, from a synthetic mic',
    'tests/e2e/browser/stt-live-draft-recorder.webkit.spec.ts': 'the live draft while recording, from a synthetic mic',
    'tests/e2e/browser/stt-long-take.webkit.spec.ts': 'a take of any length and its live text, from a synthetic mic',
    'tests/e2e/browser/voice-conversation.webkit.spec.ts': 'voice conversation turns in WebKit, from a synthetic mic; the answer is a silent clip into the muted sink',
    'tests/e2e/browser/voice-dictation-aside.webkit.spec.ts': 'voice conversation standing aside for a dictation in WebKit, from a synthetic mic; the answer is a silent clip into the muted sink',
    'tests/e2e/browser/voice-elsewhere.webkit.spec.ts': 'the card that says voice is on in WebKit: voice conversation is open under it, from a synthetic mic',
  };
  const DIRS = ['tests', 'web', 'src', 'scripts', 'plugin-store', 'packages'];
  const CODE = /\.(ts|tsx|js|mjs|cjs)$/;

  it('the mark is written in one place, and only the listed specs claim it', () => {
    expect(filesMatching(DIRS, /WalnutVoiceTest['"`][\s;),}]*$/m, CODE, /automation-silence\.test\.ts$/, 'WalnutVoiceTest')).toEqual(['tests/e2e/browser/webkit-recorder.ts']);
    expect(filesMatching(DIRS, /\bVOICE_TEST_(UA_MARK|USER_AGENT)\b/, CODE, /automation-silence\.test\.ts$|webkit-recorder\.ts$/, 'VOICE_TEST_')).toEqual(Object.keys(VOICE_TEST_SPECS).sort());
  });

  it('gets a context there, still wired through a gain of zero, and nothing else', async () => {
    for (const run of [
      (f: Realm) => silenceAutomatedAudio(f.realm),
      (f: Realm) => vm.runInNewContext(AUTOMATION_SILENCE_JS, f.realm),
    ]) {
      const f = fakeRealm(true);
      (f.realm.navigator as { userAgent?: string }).userAgent = 'Mozilla/5.0 Safari/605.1.15 WalnutVoiceTest';
      run(f);
      const Ctor = f.realm.AudioContext as new () => InstanceType<typeof f.AudioContext>;
      const ctx = new Ctor();
      expect(ctx).toBeInstanceOf(f.AudioContext);
      const osc = ctx.createOscillator();
      osc.connect(ctx.destination);
      const toDest = f.connections.filter(([, to]) => to === ctx.destination);
      expect((toDest[0][0] as { gain: { value: number } }).gain.value).toBe(0);
      await checkSilenced(f);
    }
  });
});

describe('the chime', () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.resetModules(); });

  it('never opens the audio device under automation', async () => {
    let built = 0;
    vi.stubGlobal('AudioContext', class { state = 'suspended'; constructor() { built++; } resume() { return Promise.resolve(); } suspend() { return Promise.resolve(); } });
    vi.stubGlobal('navigator', { webdriver: true });
    const added: string[] = [];
    vi.stubGlobal('window', { addEventListener: (t: string) => added.push(t), removeEventListener: () => {} });
    const { armChime, playChime } = await import('../../web/src/utils/chime');
    armChime();
    playChime('reminder');
    expect(built).toBe(0);
    expect(added).toEqual([]);
  });
});

/** Files under `dirs` (tracked or new) whose text matches `re`. */
// The scans below read much of the repo, several over the same folders: each listing and each
// file is read once per run. Read anew per scan, the voice-mark test alone read every file of
// six folders twice and passed its time limit on a loaded machine (2026-11-11, 2026-11-16).
const listings = new Map<string, string[]>();
const contents = new Map<string, string>();
// `literal`, a word every match of `re` holds, narrows the files read to those git finds it in.
function filesMatching(dirs: string[], re: RegExp, exts: RegExp, skip: RegExp, literal?: string): string[] {
  const key = [literal ?? '', ...dirs].join('\0');
  let files = listings.get(key);
  if (!files) {
    const args = literal
      ? ['grep', '-l', '-F', '--untracked', '-e', literal, '--', ...dirs]
      : ['ls-files', '--cached', '--others', '--exclude-standard', ...dirs];
    let out = '';
    try { out = execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' }); } catch (e) {
      // git grep exits 1 when nothing holds the word.
      if ((e as { status?: number }).status !== 1) throw e;
    }
    files = out.split('\n').filter((f) => f && fs.existsSync(path.join(ROOT, f)));
    listings.set(key, files);
  }
  const text = (f: string) => {
    let t = contents.get(f);
    if (t === undefined) { t = read(f); contents.set(f, t); }
    return t;
  };
  return files.filter((f) => exts.test(f) && !skip.test(f)).filter((f) => re.test(text(f))).sort();
}

describe('ratchet: every sound in the web app stays silent under automation', () => {
  const SOUND = /\bnew\s+Audio\s*\(|\bAudioContext\b|<audio\b|<video\b|speechSynthesis|SpeechSynthesisUtterance|createOscillator|\.destination\b/;
  // Each file that can make sound, and how it stays silent in a browser under automation.
  const SILENT_BY: Record<string, string> = {
    'web/src/utils/chime.ts': 'returns before it builds an AudioContext (automatedBrowser)',
    'web/src/utils/pcm-stream.ts': 'its capture node reaches the speakers only through a gain of zero, and the page silencer',
    'plugin-store/walnut-drawing/src/narration/recorder.ts': 'its capture node reaches the speakers only through a gain of zero, and the page silencer',
    'web/src/hooks/useSpeechToText.ts': 'a meter: its graph never reaches the speakers',
    'web/src/voice/stop-word-listener.ts': 'listens only: its worklet node has no output, so its graph never reaches the speakers',
    'web/src/components/common/FileContentView.tsx': 'its <audio>/<video> are muted by the page silencer, and its HTML preview runs it per load',
    'web/src/components/settings/sections/VoiceAccuracyTakeDetail.tsx': "Voice Accuracy's Play recording: an <audio> made only by the user's click, muted by the page silencer",
    'web/src/components/org/OneCardFoot.tsx': "the Card view's Play of a voice that was not heard: an <audio> made only by the user's click, muted by the page silencer",
    'web/src/apps/mail/mail-html.ts': 'drops every media element from a mail',
    'web/src/utils/file-kind.ts': 'only names the media kinds a file view shows',
    'web/src/components/settings/sections/BackupSection.tsx': "a backup's destination setting (cfg.destination), no audio",
    'web/src/components/settings/sections/backup/backup-model.ts': "a backup's destination setting (cfg.destination), no audio",
    'plugin-store/walnut-rhythm/src/web/music.ts': 'a media element in the page: muted by the page silencer',
    'web/src/components/chat/camera/CameraDock.tsx': "the chat camera's live picture and its video preview: muted elements, and the page silencer holds them",
    'web/src/components/chat/camera/camera-frames.ts': "a muted video element that reads a phone video's frames for its stills, never played aloud",
    'web/src/components/chat/camera/useCameraStream.ts': "the chat camera's live picture: a muted element with no sound track (the camera asks for no audio)",
    'web/src/hooks/useVoiceConversation.ts': "voice conversation's AudioContext: the page silencer gives it a sink of none",
    'web/src/voice/device-voice.ts': "picks the device's voice; voice-speaker.ts speaks with it (a counted no-op under the page silencer)",
    'web/src/voice/voice-speaker.ts': 'reads answers through that AudioContext (sink of none) or speechSynthesis (a counted no-op under the page silencer)',
    'web/src/voice/voice-mic.ts': 'a meter on the mic: its graph never reaches the speakers',
    'web/src/voice/late-mic.ts': "the mic a moment ago, for a recorder: its graph ends in a stream, never at the speakers",
    'web/src/voice/waiting-cue.ts': "voice conversation's waiting chime: plays into the speaker's output on that AudioContext (sink of none under the page silencer)",
  };

  it('lists every file that can make sound', () => {
    const found = filesMatching(['web/src', 'plugin-store'], SOUND, /\.(ts|tsx|js|jsx)$/, /\.test\.|automation-silence\.ts$/);
    expect(found).toEqual(Object.keys(SILENT_BY).sort());
  });

  it('the page installs the silencer before the app mounts', () => {
    const main = read('web/src/main.tsx');
    expect(main).toMatch(/silenceAutomatedAudio\(\)/);
    expect(main.indexOf('silenceAutomatedAudio()')).toBeLessThan(main.indexOf('createRoot('));
  });
});

describe('ratchet: every sandboxed frame stays silent under automation', () => {
  const FRAME = /sandbox=|sandbox:\s*['"`]/;
  const SILENT_BY: Record<string, string> = {
    'web/src/components/board/TaskBoardPane.tsx': 'wrapBoardHtml puts the silencer ahead of the board\'s scripts',
    'web/src/components/chat/RichBlocks.tsx': 'islandRuntimeScript starts with the silencer',
    'web/src/components/chat/IslandPreview.tsx': 'runs no script of its content (the runtime copies markup only) and its CSP loads no media',
    'web/src/components/common/FileContentView.tsx': 'its own origin: the server puts the silencer first in the preview bridge (preview-bridge.ts), and a test run silences it at document start',
    'web/src/components/inbox/LetterBody.tsx': 'a letter: no scripts in its sandbox, media blocked by its CSP',
    'web/src/components/inbox/StreamedLetterFrame.tsx': 'a letter over the inline size, streamed: the same sandbox and CSP as LetterBody',
    'web/src/apps/mail/MailReaderBody.tsx': 'a mail: media elements dropped (mail-html.ts), no scripts',
    'web/src/pages/PluginAppPage.tsx': 'a plugin\'s own page: a test run silences it at document start (pw-silence.ts), and Chromium mutes itself',
    'web/src/components/sessions/SessionWebView.tsx': 'another origin (a dev server): a test run silences it at document start (pw-silence.ts), and Chromium mutes itself',
  };

  it('lists every sandboxed frame', () => {
    const found = filesMatching(['web/src'], FRAME, /\.(tsx|jsx)$/, /\.test\./);
    expect(found).toEqual(Object.keys(SILENT_BY).sort());
  });

  it('letters and mail run no script', () => {
    for (const f of ['web/src/components/inbox/LetterBody.tsx', 'web/src/components/inbox/StreamedLetterFrame.tsx', 'web/src/apps/mail/MailReaderBody.tsx']) {
      const name = /sandbox=\{(\w+)\}/.exec(read(f))?.[1];
      expect(name, f).toBeTruthy();
      const decl = filesMatching(['web/src'], new RegExp(`${name}\\s*=`), /\.(ts|tsx)$/, /\.test\./)
        .map((p) => new RegExp(`${name}\\s*=\\s*([^;]+);`).exec(read(p))?.[1] ?? '').join(' ');
      expect(decl, f).not.toMatch(/allow-scripts/);
    }
  });
});

describe('every Playwright config', () => {
  const configs = filesMatching(['.'], /defineConfig\(/, /(^|\/)[\w.-]*\.config\.ts$/, /node_modules|^web\/|^vitest|^tsup|^site\//)
    .filter((f) => /@playwright\/test/.test(read(f)));

  it('silences every frame of every context it makes', () => {
    expect(configs.length).toBeGreaterThanOrEqual(8);
    for (const f of configs) expect(read(f), f).toMatch(/from '[./\w-]*pw-silence\.js'/);
    const hook = read('tests/e2e/browser/pw-silence.ts');
    expect(hook).toMatch(/runAfterCreateBrowserContext/);
    expect(hook).toMatch(/addInitScript\(\{ content: AUTOMATION_SILENCE_JS \}\)/);
    expect(hook).toMatch(/CHROMIUM_SILENT = \['--mute-audio'\]/);
  });

  it('every Chromium project mutes itself', () => {
    for (const f of configs) {
      const uses = [...read(f).matchAll(/\.\.\.devices\['Desktop Chrome'\]([^\n]*)/g)];
      for (const [, rest] of uses) expect(rest, f).toContain('launchOptions: { args: CHROMIUM_SILENT }');
    }
  });

  it('a spec that switches to another engine starts it without the Chromium switches', async () => {
    // The *.webkit.spec.ts files run in a Chromium project with browserName 'webkit', so the
    // project's launch options reach WebKit, which refuses --mute-audio (2026-11-08).
    const { engineArgs, CHROMIUM_SILENT } = await import('../e2e/browser/pw-silence');
    expect(engineArgs('chromium', CHROMIUM_SILENT)).toEqual(CHROMIUM_SILENT);
    for (const engine of ['webkit', 'firefox']) expect(engineArgs(engine, [...CHROMIUM_SILENT, '--keep'])).toEqual(['--keep']);
    expect(engineArgs('webkit', undefined)).toBeUndefined();
    expect(read('tests/e2e/browser/pw-silence.ts')).toMatch(/for \(const engine of \['webkit', 'firefox'\]\)/);
  });
});

describe('the iOS app silences its web views like the web app', () => {
  // Which iOS calls may open audio hardware, and that each checks AudioSilence first:
  // tests/ios/audio-silence-sites.test.ts.
  it('its web view script silences a page like the web silencer, with no webdriver gate', async () => {
    const src = /static let webScript = #"([\s\S]*?)"#/.exec(read('ios-native/Walnut/Core/AudioSilence.swift'))?.[1];
    expect(src).toBeTruthy();
    await checkAll((f) => vm.runInNewContext(src!, f.realm));
    // No webdriver gate: a person's realm in the app is silenced too.
    const g = fakeRealm(false);
    vm.runInNewContext(src!, g.realm);
    await checkSilenced(g);
  });
});
