/**
 * The word Done reads once the finished kind has a group of its own (experiment threads_done_group):
 * the result is his to look at. The ONE place code reads the words from: the group's head, its cards'
 * tag, its quiet lines and menus (thread-groups.ts groupLabel). A leaf with no imports, so a browser
 * spec can read it without loading the app. The experiment registry (core/experimental.ts) writes the
 * same words as plain text and never imports this file: the registry is bundled into the session
 * daemon, and a module it imported would move the daemon's version for a change of wording. The
 * group's id (`read`) and the state it holds (`answered`) are the wire's and never change with the
 * word (tests/core/org/thread-group-label-guard.test.ts).
 */
export const FOR_INFO_LABEL = 'For your information';
