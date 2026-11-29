import test from 'node:test'
import assert from 'node:assert/strict'
import { catalogStartingPrice, catalogSubscriptionPlans, formatCatalogPrice } from '../src/lib/catalog-display.ts'
import type { CatalogPlan } from '../src/lib/api.ts'

const offer = (id: string, price: number, enabled = 1): CatalogPlan => ({ id, price_cents: price, enabled, product_id: 'chatgpt', name: id, renewal_only: 0, version: 1 })
test('homepage uses the shop price for the ready-made ChatGPT account', () => {
  const offers = [offer('chatgpt-plus-1m', 13000)]
  assert.deepEqual(catalogSubscriptionPlans(offers).map(p => p.price), [130])
  assert.equal(catalogSubscriptionPlans(offers)[0].name, 'Plus · 1 个月')
  assert.equal(catalogStartingPrice(offers), 130)
  assert.equal(formatCatalogPrice(130), '130')
})
test('starting price uses purchasable tiers, retains configured prices for paused shops and never invents a price', () => {
  assert.equal(catalogStartingPrice([offer('chatgpt-plus-1m', 13000, 0)]), 130)
  assert.equal(catalogStartingPrice([]), null)
  assert.equal(catalogStartingPrice([offer('chatgpt-plus-1m', -1)]), null)
  assert.equal(catalogSubscriptionPlans([])[0].price, null)
})
