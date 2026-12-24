/** One sentence per cause for a stored conversation that cannot be read now, wherever it is met. */
import { describe, it, expect } from 'vitest'
import { HISTORY_STORAGE_NO_ANSWER, HISTORY_STORAGE_SIGNED_OUT, HISTORY_STORAGE_UNREADABLE, storedHistoryFailure, storedHistoryText } from '../../src/core/history-remote/stored-history-words.js'
import { REMOTE_CREDENTIALS_FAILED } from '../../src/core/history-remote/credential-failure.js'
import { classifyDeliveryFailure } from '../../src/providers/delivery-failure.js'
import { REMOTE_RETRY_FIRST_MS, REMOTE_RETRY_SIGN_IN_MS, noteRemoteFailure, recentRemoteFailure, resetRemoteFailures } from '../../src/providers/transcript-remote-retry.js'

const start = (why: string) => `the history of session s-1 is kept in remote storage and could not be brought back, so it was not started: ${why}`

const read = (why: string) => `fs.read failed: could not read h/s-1.jsonl.gz from remote storage: ${why}`
const words = (e: unknown) => storedHistoryFailure(e)?.words

describe('storedHistoryFailure', () => {
  it('knows a failed sign-in through every layer that wraps it, and its own text again', () => {
    const raw = read(`${REMOTE_CREDENTIALS_FAILED}: process exited 1`)
    expect(storedHistoryFailure(new Error(raw))).toEqual({ words: HISTORY_STORAGE_SIGNED_OUT })
    expect(storedHistoryText(`API 502: ${HISTORY_STORAGE_SIGNED_OUT}`)).toBe(HISTORY_STORAGE_SIGNED_OUT)
    expect(words(read('The provided token has expired.'))).toBe(HISTORY_STORAGE_SIGNED_OUT)
  })

  it('says a storage that did not answer did not answer, the way to its sign-in included', () => {
    for (const why of ['connect ETIMEDOUT 10.0.0.1:443', 'no answer: timed out after 60 s', 'Please reduce your request rate.',
      `${REMOTE_CREDENTIALS_FAILED}: getaddrinfo ENOTFOUND sts.example.com`]) expect(words(read(why)), why).toBe(HISTORY_STORAGE_NO_ANSWER)
  })

  it('names no cause it does not know: a file gone or damaged, a refusal, a full disk here; the raw reason stays with it', () => {
    for (const why of ['The specified key does not exist.', 'Access Denied', 'User is not authorized to perform: s3:GetObject', 'ENOSPC: no space left on device, write',
      'The operation is not valid for the object\'s storage class']) {
      expect(storedHistoryFailure(read(why)), why).toEqual({ words: HISTORY_STORAGE_UNREADABLE, detail: read(why) })
    }
    expect(words('h/s-1.jsonl.gz in remote storage does not match what was uploaded')).toBe(HISTORY_STORAGE_UNREADABLE)
    const text = storedHistoryText(read('Access Denied'))
    expect(storedHistoryFailure(text)).toEqual({ words: HISTORY_STORAGE_UNREADABLE, detail: read('Access Denied') })
  })

  it('is silent about every other failure', () => {
    for (const e of ['Session file read timeout (30s)', 'Reconnecting to Garden box', '', null, undefined]) expect(storedHistoryFailure(e)).toBeNull()
  })

  it('is the reason of a message that waits to continue the conversation', () => {
    expect(classifyDeliveryFailure(new Error(start(`${REMOTE_CREDENTIALS_FAILED}: exit 1`))))
      .toEqual({ kind: 'permanent', code: 'history_unavailable', reason: HISTORY_STORAGE_SIGNED_OUT })
    expect(classifyDeliveryFailure(new Error(start('h/k.gz in remote storage does not match what was uploaded'))).reason)
      .toMatch(/^Walnut could not read this from your history storage\. .*does not match/)
  })
})

describe('how long a read takes an earlier failure as its answer', () => {
  it('stays seconds for a failed sign-in however often it failed, so the page shows the conversation soon after it', () => {
    resetRemoteFailures()
    let t = 1_000_000
    for (let i = 0; i < 20; i++) {
      noteRemoteFailure('k', `could not read x from remote storage: ${REMOTE_CREDENTIALS_FAILED}: exit 1`, t)
      expect(recentRemoteFailure('k', t + REMOTE_RETRY_SIGN_IN_MS - 1)).not.toBeNull()
      expect(recentRemoteFailure('k', t + REMOTE_RETRY_SIGN_IN_MS)).toBeNull()
      t += REMOTE_RETRY_SIGN_IN_MS
    }
    noteRemoteFailure('other', 'Access Denied', t)
    expect(recentRemoteFailure('other', t + REMOTE_RETRY_FIRST_MS - 1)).not.toBeNull()
    resetRemoteFailures()
  })
})
