/**
 * Answer a Board choice and tell its Board's task: the one way a choice is answered, from the
 * Board's route (a person's click, an agent's PUT) and from a lead's task_send answers_ask in the
 * user's place (sessions/ask-answer.ts). The user's answer goes as the user; an agent's as a
 * message from that agent's session (peer provenance).
 */
import { picturesHeader } from '../answer-pictures.js'
import { getBoard } from './board-store.js'
import { markChoiceDelivery, setBoardChoice } from './board-items.js'
import { buildChoicePrompt, deliverBoardText, type BoardDelivery } from './board-delivery.js'
import { boardWriterStamp, type BoardCaller } from './board-team.js'
import { answerBeforeAskNow } from '../org/answer-before-ask-switch.js'
import { briefOffNow } from '../org/brief-off.js'
import { takenBackMeanwhile } from '../sessions/item-taken-back.js'
import type { BoxRef } from '../org/box-ref.js'

/** How long an answer waits for its choice's thread to settle (brief_off). */
export const CHOICE_THREAD_WAIT_MS = 2_000

/** `in_session`: his words reached the task's session as a message of their own (boards/choice-follow-up.ts). */
export type ChoiceDelivery = BoardDelivery | { state: 'skipped'; reason: 'unchanged' | 'cleared' | 'self' | 'in_session' }

export async function answerBoardChoice(
  boardTaskId: string,
  choiceId: string,
  input: { option?: string; text?: string; images?: string[] },
  caller: BoardCaller,
  /**
   * `inSession`: his words are in the session already as a message of their own: recorded, never over
   * an answer the Board has by then (whileOpen), and not delivered again. `relayed`: the companion
   * relayed his words; the prompt goes as that relay's row (sessions/relayed-row.ts). `said`: the words
   * Walnut read the option from, when nobody clicked it; the prompt tells them as typed. `box`: the box of
   * the thread's card he typed them in.
   */
  opts: { overrideUser?: boolean; inSession?: boolean; said?: string; relayed?: import('../sessions/relayed-row.js').RelayedAs; /** When he made it, for one his page kept while Walnut was away. */ pressedAt?: string; box?: BoxRef; /** Pressed on its thread's card. */ drewTo?: string } = {},
): Promise<{ choice: Awaited<ReturnType<typeof setBoardChoice>>['choice']; delivery: ChoiceDelivery }> {
  const result = await setBoardChoice(boardTaskId, choiceId, input, {
    writer: await boardWriterStamp(caller), overrideUser: opts.overrideUser, ...(opts.inSession ? { whileOpen: true } : {}), ...(opts.pressedAt ? { pressedAt: opts.pressedAt } : {}), ...(opts.drewTo ? { drewTo: opts.drewTo } : {}),
    ...(caller.kind === 'task' || (caller.kind === 'agent' && caller.untracked) ? { sessionId: caller.sessionId } : {}),
  })
  // His words alone, new: on the choice's thread before the prompt that says they are there.
  if (result.choice && result.changed && !opts.inSession && (input.text?.trim() || input.images?.length) && await wordsThread(boardTaskId, choiceId, result.choice)) {
    await threadSettled(import('./choice-threads.js').then((m) => m.fileChoiceWords(boardTaskId, choiceId, result.choice!, opts)))
  }
  let delivery: ChoiceDelivery
  if (!result.choice) delivery = { state: 'skipped', reason: 'cleared' }
  // The same answer again: nothing to say, unless its last delivery did not go out.
  else if (!result.changed && !result.choice.undelivered) delivery = { state: 'skipped', reason: 'unchanged' }
  // The board task's own session answering its own choice: it knows already.
  else if (caller.kind === 'task' && caller.taskId === boardTaskId) delivery = { state: 'skipped', reason: 'self' }
  else if (opts.inSession) delivery = { state: 'skipped', reason: 'in_session' }
  else {
    const board = await getBoard(boardTaskId)
    const text = await picturesHeader(result.choice.images) + await buildChoicePrompt(board?.html ?? '', choiceId, result.choice, await wordsThread(boardTaskId, choiceId, result.choice), opts.said)
    let row: string | undefined
    delivery = await deliverBoardText(boardTaskId, text, { choice: choiceId, option: result.choice.option },
      caller.kind === 'human' ? { ...(opts.relayed ? { relayed: opts.relayed } : {}), onRow: (id) => { row = id }, words: [opts.said ?? result.choice.label ?? result.choice.option, result.choice.text].filter((w) => w?.trim()).join('\n') } : { callerSid: caller.sessionId })
    result.choice = await markChoiceDelivery(boardTaskId, choiceId, result.choice, delivery.state !== 'stored', row)
    if (row && 'sessionId' in delivery) await takenBackMeanwhile(row, delivery.sessionId)
  }
  // brief_off: the choice's thread settles before the answer returns, so the card a click came from reads it at once.
  if (briefOffNow()) {
    await threadSettled(import('./choice-threads.js').then((m) => m.syncBoardChoiceThreads(boardTaskId)))
    // His own words are his message on that thread: it names the session they went to.
    const sid = 'sessionId' in delivery ? delivery.sessionId : undefined
    if (sid && result.choice && !result.choice.option) await (await import('./choice-threads.js')).noteChoiceWordsSent(boardTaskId, choiceId, result.choice, sid)
  }
  return { choice: result.choice, delivery }
}

/** Until `write` is done; a slow store never holds the answer past CHOICE_THREAD_WAIT_MS (the write goes on). */
async function threadSettled(write: Promise<unknown>): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  await Promise.race([write.catch(() => undefined), new Promise<void>((resolve) => { timer = setTimeout(resolve, CHOICE_THREAD_WAIT_MS); timer.unref?.() })])
  clearTimeout(timer)
}

/** The thread his words alone are filed on (choice-threads.ts), named to the session that answers them; undefined for a pick, an agent's words, or no such thread. */
async function wordsThread(board: string, choiceId: string, choice: { option: string; text_by?: string }): Promise<string | undefined> {
  if (choice.option || choice.text_by || !briefOffNow() || !answerBeforeAskNow()) return undefined
  return (await import('./choice-threads.js')).choiceThreadOf(board, choiceId)
}
