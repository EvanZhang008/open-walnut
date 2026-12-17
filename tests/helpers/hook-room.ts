/**
 * The room of one string of a host spawn template (host-start-core.ts MAX_TEMPLATE_STRING): each long
 * hook of a session rides one of its own (hook-files.ts compactHookArgs), so this is the most one
 * hook's text may take, and no longer a ceiling on all of them together.
 *
 * Until 2026-12-17 it was: a host server from before hook files got every hook in one settings
 * string, gzipped and in base64, and the hooks of every team shared its 120 KB. 2026-12-03 a third
 * of it was left; the readback check took 9 KB (12-04) and 5 KB more (12-12), the transcript read
 * guard 11 KB (12-14), and on 12-17 the readback check's decision hold took 3.3 KB and put the string
 * at 113.6 KB, past its budget, with main red for the next hook change. That form is gone: such a
 * server starts no session and gets no template until it updates
 * (tests/providers/hook-files-required-ratchet.test.ts).
 */
export const HOOK_ROOM_CHARS = 120 * 1024
