import test from 'node:test'
import assert from 'node:assert/strict'
import { catalogOfferSummary, catalogStartingPrice, catalogSubscriptionPlans, formatCatalogPrice, museShelfSummary, resolveCatalogPlan } from '../src/lib/catalog-display.ts'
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

const museOffer = (id: string, price: number, enabled = 1): CatalogPlan => ({ ...offer(id, price, enabled), product_id: 'muse' })

test('detail pages pick an enabled plan when the default or selection is delisted', () => {
  const plans = [
    { id: 'muse-1b', enabled: false },
    { id: 'muse-boost-1b', enabled: true },
    { id: 'muse-invite-assist', enabled: true },
  ]
  assert.equal(resolveCatalogPlan(plans, 'muse-1b', 'muse-boost-1b')?.id, 'muse-boost-1b')
  assert.equal(resolveCatalogPlan(plans, 'muse-invite-assist', 'muse-boost-1b')?.id, 'muse-invite-assist')
  assert.equal(resolveCatalogPlan(plans, 'unknown', 'muse-1b')?.id, 'muse-boost-1b')
  assert.equal(resolveCatalogPlan([{ id: 'paused', enabled: false }], 'paused', 'paused')?.id, 'paused')
})

test('Muse shelf copy only mentions the enabled plan shapes', () => {
  const offers = [
    museOffer('muse-1b', 50, 0),
    museOffer('muse-2b', 1490, 0),
    museOffer('muse-boost-1b', 50),
    museOffer('muse-boost-30b', 1500),
    museOffer('muse-invite-assist', 500),
  ]
  assert.deepEqual(museShelfSummary(offers), {
    badge: 'Token 代充 / 邀请协助',
    spec: 'Token 代充 · 新用户邀请协助',
    price: 0.5,
    unit: ' / B',
  })
  assert.deepEqual(museShelfSummary([museOffer('muse-invite-assist', 500)]), {
    badge: '邀请协助',
    spec: '新用户邀请协助',
    price: 5,
    unit: ' / 个邀请码',
  })
  assert.deepEqual(museShelfSummary([museOffer('muse-1b', 50), museOffer('muse-boost-1b', 50)]), {
    badge: '成品号 / Token 代充',
    spec: '成品号 · Token 代充',
    price: 0.5,
    unit: ' / B',
  })
})
