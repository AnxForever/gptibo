import test from 'node:test'
import assert from 'node:assert/strict'
import { orderPollingPeriod } from '../src/lib/order-polling.ts'

const now = 1_000_000
const paid = { mode: 'live', status: 'processing', paymentStatus: 'paid', createdAt: now - 10_000, startedAt: now - 10_000 }

test('paid fulfillment polls every second during the immediate delivery window', () => {
  assert.equal(orderPollingPeriod([paid], 'checkout', now), 1000)
  assert.equal(orderPollingPeriod([{ ...paid, status: 'session' }], 'orders', now), 1000)
})

test('stalled paid fulfillment falls back to five seconds', () => {
  assert.equal(orderPollingPeriod([{ ...paid, startedAt: now - 120_000 }], 'checkout', now), 5000)
})

test('unpaid checkout keeps the slower payment polling cadence', () => {
  assert.equal(orderPollingPeriod([{ mode: 'live', status: 'pending', paymentStatus: 'unpaid', createdAt: now }], 'checkout', now), 5000)
})

test('idle pages and demo processing retain their existing cadence', () => {
  assert.equal(orderPollingPeriod([], 'orders', now), 15000)
  assert.equal(orderPollingPeriod([], 'home', now), 30000)
  assert.equal(orderPollingPeriod([{ mode: 'demo', status: 'processing', createdAt: now }], 'home', now), 1500)
})
