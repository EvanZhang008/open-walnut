// The answers a take can have read aloud (`--answer=<id>`; `repo` when none is named). They differ in
// their words on purpose: the stop word's listener hands what is left of the answer to a speech engine,
// and what the engine makes of it depends on what the answer says. `halt`, `still` and `words` hold
// the stop words themselves (stop, wait) and words that sound like them (start, still); `zh` is Chinese
// and holds its words for stop and wait. Each needs its speech files (make-speech.sh; the pieces the
// page asks for are in speech-texts.json).
export const ANSWERS = {
  repo: 'Here is what I found in the repository. The voice mode keeps one microphone open for the whole conversation, and it reads every answer aloud through the speaker. While it reads, the microphone hears the speaker too, so the page has to tell the answer from the person. The first change asks the browser to cancel the sound it plays itself. The second change keeps listening while the session is still working.',
  report: 'The report has three parts. The first part lists the files that changed this week and who changed them. The second part shows how long each test took, sorted from the slowest to the fastest. The third part is a short list of things to look at tomorrow. I put the full numbers in a table at the end, so you can read them later.',
  halt: 'Here is how the build works. First, stop the old server and wait until it is gone. Then start the new one, and wait while it warms up. If it is still starting after a minute, stop it and start again. Do not stop the database, it must stay up the whole time. When the page loads, the start is done.',
  still: 'The test is still running, so wait a little. It will stop by itself when the last step is done. I would not start a second run now, because two runs still share one folder, and the second would stop the first. Wait for the result, then start the next one. If you want it to stop now, just say stop.',
  words: 'Yes. Stop. Wait a moment. Okay, start. Still there? Right. Stop here. Wait. Now start again. Good. Stop. That was the short list. Wait, there is one more. Start with the first file. Stop when the tests are green. Still red? Wait for the build. Then stop.',
  zh: '\u597d\u7684\uff0c\u6211\u5148\u505c\u4e00\u4e0b\uff0c\u7b49\u4e00\u4e0b\u518d\u7ee7\u7eed\u3002\u8fd9\u4e2a\u4efb\u52a1\u8fd8\u5728\u8dd1\uff0c\u4f60\u53ef\u4ee5\u5148\u7b49\u7b49\u3002\u5982\u679c\u60f3\u8ba9\u5b83\u505c\u4e0b\u6765\uff0c\u5c31\u8bf4\u505c\u3002\u7b49\u5b83\u8dd1\u5b8c\u4ee5\u540e\uff0c\u6211\u518d\u5f00\u59cb\u4e0b\u4e00\u6b65\u3002\u73b0\u5728\u4e0d\u7528\u505c\uff0c\u4e5f\u4e0d\u7528\u91cd\u65b0\u5f00\u59cb\uff0c\u7b49\u7ed3\u679c\u51fa\u6765\u5c31\u884c\u3002',
}
