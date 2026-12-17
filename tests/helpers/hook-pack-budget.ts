/**
 * What a session's hooks may take in the one settings string an older host server gets them in
 * (hook-files.ts packHookArgs: each long hook gzipped and in base64), shared by the land's fast
 * ratchet (tests/providers/hook-pack-budget-ratchet.test.ts) and the start tests of
 * tests/providers/spawn-template-parity.test.ts.
 *
 * The room is one argv string (host-start-core.ts MAX_TEMPLATE_STRING; Linux gives one 128 KB), and
 * it cannot grow. 2026-12-03 a third of it was left for the next hooks; 2026-12-04 the readback check
 * (readback-guard-hook.ts, its program in one command) took 9 KB, and 30% stayed. 2026-12-12 the
 * check's cause hold took 5 KB more, to 90 KB. 2026-12-14 the transcript read guard
 * (transcript-read-guard-hook.ts) took 11 KB packed, to 100 KB, and a tenth of the room stayed.
 * 2026-12-17 the readback check's decision hold (a card that waits on the user says what was checked)
 * took 3.3 KB packed, to 113.6 KB, and went past that tenth unseen: no land ran a test of the size.
 * The budget is the last 5% now: 3 KB stay. A hook that needs more takes it out of a hook's own text,
 * or waits until no host server is older than hook-files-v1 and the packed form goes.
 */
export const HOOK_ROOM_CHARS = 120 * 1024
export const PACKED_HOOKS_MAX_CHARS = HOOK_ROOM_CHARS * 0.95
