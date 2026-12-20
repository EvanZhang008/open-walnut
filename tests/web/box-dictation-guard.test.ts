/**
 * The plain boxes' dictation, read from the source (web/src/hooks/useBoxDictation.ts).
 *
 * 2026-12-19: the rules for someone typing in a box while dictated words arrive
 * (web/src/utils/dictation-landing.ts, R1 to R4) held in the composer only. Every other plain
 * box wrote the words with its own two functions of them: a live draft threw the caret to the
 * end of the box, words went into the middle of a word being typed, and a landing wrote into
 * the text an input method was composing. The hook now holds the composer's state and calls
 * the composer's functions. What is run is in tests/web/box-dictation-typing.test.ts (the
 * rules), tests/web/box-dictation-run.test.ts (seeded sequences) and
 * tests/web/mic-input-submit-waits.test.ts (the send that waits). Read here, each a class that
 * fails when a new member appears:
 *
 *   who writes dictated words into a box without the rules (two are left, each with the
 *   branch that brings it under them);
 *   who moves the hook's places, who writes its text and the box, and who places its caret
 *   (one each);
 *   whether the hook hears an input method, and whether whoever sends a box's words waits
 *   for the words that wait for one;
 *   whether every box hands the hook a setter that holds the words when it returns, read
 *   through shared boxes to every place that uses them (tests/web/box-setter-scan.ts).
 */
import { describe, expect, it } from 'vitest'
import { scannedFiles } from './capture-open-scan'
import { assignersOf, bodyOf, callersOf, dictationFiles, sourceOf, valueWritersOf } from './dictation-caret-scan'
import { micBoxSetters, placesFollowed, sampleSetters } from './box-setter-scan'

const HOOK = 'web/src/hooks/useBoxDictation.ts'
const BOX_MIC = 'web/src/components/common/BoxMic.tsx'
const QUICK_TAKE = 'web/src/components/quickbar/useQuickTake.ts'
const QUICK_BAR = 'web/src/components/quickbar/QuickBar.tsx'
const COMPOSER = 'web/src/components/chat/ChatInput.tsx'
const RULES = 'web/src/utils/dictation-landing.ts'

describe('dictated words reach a plain box by the landing rules', () => {
  it('every file handed dictated words lands them by the rules, hands them on, or is listed with what is still to do', () => {
    /** Hand the words on and write them nowhere. */
    const HANDS_ON = ['web/src/components/common/MicButton.tsx', 'web/src/hooks/useSpeechToText.ts', 'web/src/utils/stt-final-text.ts']
    /** Write the words into a box of their own, not by the rules. The list only gets shorter. */
    const NOT_YET: Record<string, string> = {
      'web/src/components/common/EditorMic.tsx': 'the notes editor (a rich-text editor, its own selection model): a branch of its own',
      'web/src/components/sessions/SessionNotes.tsx': 'the session note (a contentEditable with its own model, the words are put at the end of the note): a branch of its own',
      'web/src/hooks/useEditorDictation.ts': 'the notes editor\'s writer: with EditorMic',
    }
    // The composer and the hook call the rules themselves; the box mic and the quick bar go through the hook.
    const byTheRules = (file: string) => (file === HOOK ? /\blandWords\(/ : /\buseBoxDictation\(|\blandWords\(/).test(sourceOf(file))
    expect(dictationFiles().filter((file) => !HANDS_ON.includes(file) && !byTheRules(file))).toEqual(Object.keys(NOT_YET).sort())
  })

  it('a landing is worked out by the rules alone: the composer and the hook ask them, the box mic and the quick bar ask the hook', () => {
    const page = scannedFiles().page
    const calling = (pattern: RegExp) => page.filter((file) => pattern.test(sourceOf(file))).sort()
    // Where the words go and what becomes of the caret: nobody does that arithmetic beside the rules.
    expect(calling(/\b(spliceDictation|landDictation)\(/)).toEqual([RULES])
    expect(calling(/\b(landWords|landRefined)\(/)).toEqual([COMPOSER, HOOK, RULES].sort())
    expect(calling(/\buseBoxDictation\(/).filter((file) => file !== HOOK)).toEqual([BOX_MIC, QUICK_TAKE].sort())
  })
})

describe('the hook: its places move in one function, its text is written in one, its caret placed in one', () => {
  const source = sourceOf(HOOK)

  it('the dictation\'s state is assigned in the listed functions only, and one of them moves its places with the text', () => {
    expect(assignersOf(HOOK, source, 'dRef')).toEqual([
      'follow', // THE one that moves the places with the text: followEdit
      'landArrival', // a landing
      'landHeld', // no composition is left to wait for: what waited is due
      'listen', // the box's compositionstart
      'reset', // the box sent, or moved to another object
      'said', // a key or an input event says an input method composes
      'settled', // the take is over for the mic
      'take', // words arrive: they land or wait
    ])
    expect(callersOf(HOOK, source, 'followEdit')).toEqual(['follow'])
    // Every arrival asks whether an input method composes, and every landing follows the text first.
    expect(callersOf(HOOK, source, 'arrive')).toEqual(['take'])
    expect(bodyOf(HOOK, source, 'landArrival')).toMatch(/^\{\s*follow\(textRef\.current\);/)
  })

  it('one function writes the box and hands the text to the owner, and one places a caret', () => {
    // What a write does is run in tests/web/box-dictation-caret.test.ts and box-dictation-typing.test.ts
    // (the box first, in the task of the landing). Read here: that nobody else does any of it.
    expect(valueWritersOf(HOOK, source)).toEqual(['put'])
    expect(source.match(/setTextRef\.current\(/g)).toHaveLength(1)
    expect(bodyOf(HOOK, source, 'put')).toMatch(/setTextRef\.current\(write\.text\)/)
    expect(callersOf(HOOK, source, 'put')).toEqual(['landArrival'])
    expect(callersOf(HOOK, source, 'focus')).toEqual(['put'])
    expect(callersOf(HOOK, source, 'setSelectionRange')).toEqual(['placeCaret'])
    // With the write, and in the commit that shows its text (a box React wrote twice).
    expect(callersOf(HOOK, source, 'placeCaret')).toEqual(['put', 'useBoxDictation'])
  })

  it('the hook hears an input method on the box itself, and lands what waited in a task after its end, however that end is heard', () => {
    for (const event of ['compositionstart', 'compositionend', 'keydown', 'input', 'blur']) expect(source, event).toMatch(new RegExp(`\\['${event}', `))
    expect(callersOf(HOOK, source, 'compositionEnded')).toEqual(['landHeld'])
    // After a composition's end in a task of its own; at once when the send is asked a second time
    // (the hook that goes lands them too, through a ref: tests/web/box-dictation-typing.test.ts runs it).
    expect(callersOf(HOOK, source, 'landHeld')).toEqual(['landAfterComposition', 'landNow'])
    expect(bodyOf(HOOK, source, 'landAfterComposition')).toMatch(/setTimeout\(/)
    // The end heard, the box left or replaced by another element ('listen' holds those), and a key or an input event that says so.
    expect(callersOf(HOOK, source, 'landAfterComposition')).toEqual(['listen', 'said'])
    expect(callersOf(HOOK, source, 'composingSaid')).toEqual(['said'])
  })

  it('whoever holds the hook hands it the recorder\'s own answer to "a take runs", and tells it when the mic is idle again', () => {
    // What is typed while the recorder runs is typed during the take (tests/web/box-dictation-run.test.ts
    // runs a take begun by Retry through BoxMic, tests/web/quickbar-take-dictation.test.ts the quick bar's lines).
    const mic = sourceOf(BOX_MIC)
    expect(mic).toMatch(/useBoxDictation\(boxRef, text, setText, \(\) => micControl\.current\?\.busy\(\) \?\? false\)/)
    expect(mic).toMatch(/onSettled=\{dictation\.settled\}/)
    const take = sourceOf(QUICK_TAKE)
    expect(take).toMatch(/useBoxDictation\(messageBox, bar\.text, bar\.setText, \(\) => takeRuns\.current\(\)\);[\s\S]{0,200}?takeRuns\.current = stt\.isBusy;/)
    expect(take).toMatch(/const takeSettled = dictation\.settled;\s*useEffect\(\(\) => \{ if \(!takeBusy\) takeSettled\(\); \}, \[takeBusy, takeSettled\]\);/)
  })

  it('whoever sends a box\'s words waits for the words that wait for an input method', () => {
    // The box mic's handle: a send gate asks `busy` and waits for `finish`.
    const mic = sourceOf(BOX_MIC)
    expect(mic).toMatch(/busy: \(\) => \(micControl\.current\?\.busy\(\) \?\? false\) \|\| wordsWait\(\),/)
    expect(mic).toMatch(/finish: async \(\) => \{[\s\S]{0,600}?await \(micControl\.current\?\.finish\(\)[^;]*;\s*await landed\(\);/)
    // And never in a loop of its own: the takes it waits for in a row have a limit.
    expect(mic).toMatch(/for \(let takes = 1; ; takes\+\+\) \{[\s\S]{0,300}?takes >= MAX_TAKES_WAITED/)
    // The quick bar reads the box for the send only once they are in it.
    const take = bodyOf(QUICK_TAKE, sourceOf(QUICK_TAKE), 'finishTake')
    const order = ['await stt.finishRecording()', 'await dictation.landed()', 'tookWords()'].map((part) => take.indexOf(part))
    expect(order.every((at) => at >= 0), take).toBe(true)
    expect(order).toEqual([...order].sort((a, b) => a - b))
    // The bar's own sends (Enter, Enter while the mic opens, the key during the count, the
    // count's own end) ask the take's gate, which waits for the message's words still on their
    // way: none calls the bar's send straight (2026-12-20: the plain Enter did, and sent the
    // text from before them).
    expect(sourceOf(QUICK_TAKE)).toMatch(/busy: \(\) => dictation\.wordsWait\(\),\s*finish: async \(\) => \{ await dictation\.landed\(\); return \{ error: null \}; \},\s*wordsGoNow: \(\) => dictation\.landNow\(\),/)
    expect(sourceOf(QUICK_TAKE)).toMatch(/const sendGate = useSendAfterDictation\(\[wordsOnTheirWay\], \(\) => bar\.send\(\)\);[\s\S]*?sendNow: sendGate\.send,/)
    const quickBar = sourceOf(QUICK_BAR)
    expect(quickBar.match(/(?<![\w.])send\(\)/g) ?? [], 'a send of the bar that does not wait').toEqual([])
    expect(quickBar.match(/(?<![\w.])sendNow\(\)/g) ?? []).toHaveLength(3)
    // Each stops the count first: the count's end asks the same gate, and a gate asked a second
    // time while it waits cancels.
    expect(quickBar.match(/stopCount\(\);\s+sendNow\(\)/g) ?? []).toHaveLength(3)
    // In the take itself the bar's send is called in two places only: by the take's end, with
    // the words it read after `landed()`, and by the gate. The count's own end asks the gate
    // (2026-12-20: its timer called the bar's send, and a refined final that came during the
    // count and was not drawn yet was left out of the message).
    const quickTake = sourceOf(QUICK_TAKE)
    expect(quickTake.match(/\bbar\.send\(/g) ?? [], 'a send of the bar from the take that does not wait').toHaveLength(2)
    expect(quickTake).toMatch(/if \(said\) bar\.send\(\{ to, words \}, stay\);/)
    expect(quickTake).toMatch(/setCountdownAt\(null\); sendGate\.send\(\); \}, SEND_COUNTDOWN_MS\)/)
    // A new caller of the hook that sends its box's words fails here until it waits too.
    for (const file of scannedFiles().page.filter((f) => f !== HOOK && /\buseBoxDictation\(/.test(sourceOf(f)))) expect(sourceOf(file), file).toMatch(/\blanded\b/)
  })
})

describe('every box with a mic hands the hook a setter that holds the words when it returns', () => {
  const uses = micBoxSetters()
  const key = (u: { file: string; box: string; setter: string }) => `${u.file} ${u.box} ${u.setter}`
  const why = (u: (typeof uses)[number]) => `${u.file}:${u.line} ${u.box} ${u.setter}: ${u.verdict.ok ? u.verdict.how : u.verdict.why}`

  it('each setter puts the words into React state, or into a store that tells its listeners, in its own call: read through shared boxes to every place that uses them', () => {
    // BoxMic.tsx's own three hand on what their users give them, and each user is read itself.
    const own = uses.filter((u) => u.file !== BOX_MIC)
    expect(uses.filter((u) => u.file === BOX_MIC).map((u) => `${u.box} ${u.setter}`)).toEqual(['useBoxDictation() setText', '<BoxMic {...}> {...mic}', '<MicField setText> setText'])
    expect(own.length, 'the scan finds the page\'s boxes').toBeGreaterThan(100)
    /** Not read to the end, with why each is right. */
    const NOT_READ: Record<string, string> = {
      'web/src/plugins/views.tsx <BoxMic setText> onChange': 'the mic a plugin puts beside its own box (walnut.ui.views.MicButton): `onChange` is the plugin\'s code, which this repository does not hold',
    }
    const failing = own.filter((u) => !u.verdict.ok)
    expect(failing.map(key), `a setter that does not hold the words when it returns shows them in a later commit, and the caret is then where the engine left it (tests/web/box-setter-scan.ts):\n${failing.map(why).join('\n')}`).toEqual(Object.keys(NOT_READ))
    expect([...new Set(own.filter((u) => u.verdict.ok).map((u) => (u.verdict.ok ? u.verdict.how : '')))].sort()).toEqual(['a store that tells its listeners', 'useState'])
  })

  it('a shared box is read at every place of the page that uses it', () => {
    const followed = placesFollowed()
    // The two with the most users; each of the rest is read the same way (the scan follows any prop).
    for (const shared of ['AnswerBox.onChange', 'SearchField.setText']) expect(followed[shared] ?? 0, `${shared}: ${JSON.stringify(followed)}`).toBeGreaterThan(5)
    // And every box of the page is one of the three the hook is reached through.
    expect((followed['BoxMic.setText'] ?? 0) + (followed['MicField.setText'] ?? 0) + (followed['MicInput.setText'] ?? 0)).toBe(uses.filter((u) => u.box.startsWith('<')).length)
  })

  it('reads the shapes it guards against, and what is beside them', () => {
    const sample = (body: string) => sampleSetters('sample.tsx', `import { useState, useRef, startTransition } from 'react'\n${body}`)
      .map((u) => `${u.box} ${u.setter}: ${u.verdict.ok ? u.verdict.how : u.verdict.why.replace(/^sample\.tsx:\d+: /, '')}`)
    const state = 'const [t, setT] = useState(\'\');'
    // Stored later: a timer, a transition, a promise.
    expect(sample(`function A() { ${state} return <MicInput value={t} setText={(v) => { setTimeout(() => setT(v), 0) }} /> }`)).toEqual(['<MicInput setText> (v) => { setTimeout(() => setT(v), 0) }: the words are stored later (setTimeout)'])
    expect(sample(`function A() { ${state} return <MicInput value={t} setText={(v) => startTransition(() => setT(v))} /> }`)).toEqual(['<MicInput setText> (v) => startTransition(() => setT(v)): the words are stored later (startTransition)'])
    expect(sample(`function A() { ${state} const save = (v) => { void api.save(v).then(() => setT(v)) }; return <BoxMic boxRef={r} text={t} setText={save} /> }`)).toEqual(['<BoxMic setText> save: the words are stored later (then)'])
    // Kept where React does not look.
    expect(sample('function A() { const kept = useRef(\'\'); return <MicInput value={kept.current} setText={(v) => { kept.current = v }} /> }')).toEqual(['<MicInput setText> (v) => { kept.current = v }: the words are handed to no call'])
    // A shared box is as good as its worst user.
    const shared = 'function Shared({ value, onChange }) { return <BoxMic boxRef={r} text={value} setText={onChange} /> }'
    expect(sample(`${shared}\nfunction A() { ${state} return <Shared value={t} onChange={setT} /> }\nfunction B() { ${state} return <Shared value={t} onChange={(v) => { requestAnimationFrame(() => setT(v)) }} /> }`))
      .toEqual(['<BoxMic setText> onChange: the words are stored later (requestAnimationFrame)'])
    expect(sample(`${shared}\nfunction A() { ${state} return <Shared value={t} onChange={setT} /> }`)).toEqual(['<BoxMic setText> onChange: useState'])
    // Beside them: the setter itself, one inside a function, an updater, one of two by a condition, a helper that makes it.
    expect(sample(`function A() { ${state} return <MicInput value={t} setText={setT} /> }`)).toEqual(['<MicInput setText> setT: useState'])
    expect(sample(`function A() { ${state} const [e, setE] = useState(false); return <MicInput value={t} setText={(v) => { setT(v); if (e) setE(false) }} /> }`)).toEqual(['<MicInput setText> (v) => { setT(v); if (e) setE(false) }: useState'])
    expect(sample('function A() { const [f, setF] = useState({ name: \'\' }); return <MicInput value={f.name} setText={(name) => setF((was) => ({ ...was, name }))} /> }')).toEqual(['<MicInput setText> (name) => setF((was) => ({ ...was, name })): useState'])
    expect(sample(`function A({ other }) { ${state} const [u, setU] = useState(''); const set = other ? setU : setT; return <MicInput value={t} setText={set} /> }`)).toEqual(['<MicInput setText> set: useState'])
    expect(sample('function A() { const [f, setF] = useState({}); const field = (name) => (v) => setF((was) => ({ ...was, [name]: v })); return <MicInput value={f.title} setText={field(\'title\')} /> }')).toEqual(['<MicInput setText> field(\'title\'): useState'])
  })
})
