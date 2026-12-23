import test from 'node:test'
import assert from 'node:assert/strict'
import { summarizeMuseInvites } from '../shared/muse-invites.ts'

test('Muse 邀请奖励汇总按状态计数并累计真实到账 token', () => {
  const summary = summarizeMuseInvites([
    { state: 'available', rewardTokens: 0 },
    { state: 'assigned', rewardTokens: 0 },
    { state: 'redeemed', rewardTokens: 0 },
    { state: 'rewarded', rewardTokens: 1000 },
    { state: 'rewarded', rewardTokens: 2000 },
    { state: 'rejected', rewardTokens: 0 },
  ])
  assert.deepEqual(summary, { total: 6, available: 1, assigned: 1, redeemed: 1, rewarded: 2, rejected: 1, rewardTokens: 3000 })
})
