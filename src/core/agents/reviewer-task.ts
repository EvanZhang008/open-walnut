/**
 * Which subtasks are reviewers, in ONE module the server and the browser share (no imports): the
 * engine split and Engines compared count a reviewer toward its parent's work (engine-split.ts,
 * usage/engine-compare.ts), and Pure leader's Auto never counts one (org/pure-leader-auto.ts:
 * 2026-12-14, a coding task with twelve finished reviews became a Pure leader when a 13th opened).
 */

/**
 * A reviewer subtask: its title starts with "review", "reviewer", "verifier" or "verify:" (after a bracketed tag and a
 * kind such as "code"), never a title that only mentions one ("Fix the reviewer assignment bug"). Tasks are titled in the
 * user's reply language, so the Chinese words for a review ("\u8bc4\u5ba1", a re-review "\u590d\u5ba1", with a round
 * "\u7b2c 2 \u8f6e" or a phase tag such as "B3") count too, followed by a colon, a space or nothing: never one that goes
 * on into another word ("review comments").
 */
export const REVIEW_RE = /^\s*(?:\[[^\]]*\]\s*)?(?:(?:(?:code|ui|ux|design|final|second|independent|fresh|claude|gpt)\s+)*(?:review(?:er)?\b|verifier\b|verif(?:y|ication)\s*:)|(?:[a-z]\d+\s+)?(?:\u72ec\u7acb|\u4ee3\u7801|\u6700\u7ec8)?(?:\u8bc4\u5ba1|\u590d\u5ba1)(?:\s*(?:\u7b2c\s*)?[\d\u4e00\u4e8c\u4e09\u56db\u4e94\u516d\u4e03\u516b\u4e5d\u5341]+\s*\u8f6e)?(?:\s*[:\uff1a]|\s|$))/i;

/** A reviewer subtask counts toward its parent's work (engine-compare.ts), so it takes no turn of the split. */
export function isReviewerTask(task: { parent_task_id?: string; title?: string }): boolean {
  return !!task.parent_task_id && REVIEW_RE.test(task.title ?? '');
}
