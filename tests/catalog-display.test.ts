import test from 'node:test'
import assert from 'node:assert/strict'
import { catalogOfferSummary, catalogStartingPrice, catalogSubscriptionPlans, formatCatalogPrice } from '../src/lib/catalog-display.ts'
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

const xOffer = (id: string, price: number, stock?: number | null, enabled = 1): CatalogPlan => ({ ...offer(id, price, enabled), product_id: 'x-premium', stock })

test('multi-plan cards show the lowest available price and count only enabled plans', () => {
  const available = xOffer('standard', 3500, 3)
  const plans = [xOffer('long', 6500, 5), xOffer('short', 1000, 0), xOffer('paused', 500, null, 0), available]
  assert.deepEqual(catalogOfferSummary(plans), { lowest: available, stock: 8 })
})

test('an unreported stock count keeps a plan available and the total undisclosed', () => {
  for (const count of [null, undefined]) {
    const uncounted = xOffer('short', 3500, count)
    assert.deepEqual(catalogOfferSummary([xOffer('long', 6500, 5), uncounted]), { lowest: uncounted, stock: null })
  }
})

test('sold-out cards retain the lowest enabled price, while empty and paused cards have no price or stock', () => {
  const soldOut = xOffer('short', 3500, 0)
  const paused = xOffer('paused', 500, 15, 0)
  assert.deepEqual(catalogOfferSummary([paused, xOffer('long', 6500, 0), soldOut]), { lowest: soldOut, stock: 0 })
  assert.deepEqual(catalogOfferSummary([paused]), { lowest: undefined, stock: null })
  assert.deepEqual(catalogOfferSummary([]), { lowest: undefined, stock: null })
})
