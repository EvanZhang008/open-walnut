/**
 * The switch of threads_holding_ack as the server reads it at boot (core/org/holding-ack-switch.ts
 * readHoldingAckAtBoot, called by web/server.ts before it answers a route): the experiments it needs
 * and the moment recorded in config.yaml (`experimental_on`) are read before any reader asks, so a
 * restart keeps the moment and the first read already agrees with the page (review of round 1, R1
 * and R3). Invented data.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { setExperimentConfigReader } from '../../../src/core/experimental-cache.js'
import { forgetHoldingAck, holdingAckNow, holdingAckSince, readHoldingAckAtBoot } from '../../../src/core/org/holding-ack-switch.js'
import { forgetReplyIsCard } from '../../../src/core/org/reply-is-card-switch.js'
import { holdingAckRead } from '../../../src/core/org/thread-view.js'

const ON = { threads_reminder: true, threads_kept_by_walnut: true, threads_one_matter: true, threads_reply_tag: true, threads_reply_is_card: true, threads_card_boxes: true, threads_holding_ack: true }
const MOMENT = '2026-12-08T05:10:00.250Z'

afterEach(() => { forgetHoldingAck(); forgetReplyIsCard(); setExperimentConfigReader(undefined as never) })

describe('the switch read at boot', () => {
  it('a recorded moment survives the restart: in force with it, before any status sync ran', async () => {
    setExperimentConfigReader(async () => ({ experimental: ON }))
    await readHoldingAckAtBoot(async () => ({ experimental_on: { threads_holding_ack: MOMENT } }))
    expect(holdingAckNow()).toBe(true)
    expect(holdingAckSince()).toBe(MOMENT)
    expect(holdingAckRead()).toBe(true)
  })

  it('on with none recorded: the moment is now, so everything already there is old', async () => {
    setExperimentConfigReader(async () => ({ experimental: ON }))
    const before = Date.now()
    await readHoldingAckAtBoot(async () => ({}))
    expect(Date.parse(holdingAckSince()!)).toBeGreaterThanOrEqual(before)
  })

  it('off, or on without the boxes: not in force, no moment, whatever is recorded', async () => {
    for (const experimental of [{ ...ON, threads_holding_ack: false }, { ...ON, threads_card_boxes: false }]) {
      setExperimentConfigReader(async () => ({ experimental }))
      await readHoldingAckAtBoot(async () => ({ experimental_on: { threads_holding_ack: MOMENT } }))
      expect(holdingAckSince()).toBeUndefined()
      expect(holdingAckRead()).toBe(false)
    }
  })
})
