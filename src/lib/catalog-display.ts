import type { CatalogPlan } from './api.ts'
import { PLANS } from './demo-orders.ts'

// The shelf now carries one ready-made ChatGPT Plus account; the retired Plus
// and Pro rows stay out of the visible plan list but remain in ORDER_PLANS for
// historical orders.
const subscriptionTiers = PLANS.filter(plan => plan.productId === 'chatgpt').map(plan => ({ id: plan.id, name: plan.name }))
export function catalogSubscriptionPlans(offers: CatalogPlan[]) {
  return subscriptionTiers.map(tier => {
    const offer = offers.find(o => o.product_id === 'chatgpt' && o.id === tier.id)
    return { ...tier, price: offer && Number.isSafeInteger(offer.price_cents) && offer.price_cents >= 0 ? offer.price_cents / 100 : null, enabled: Boolean(offer?.enabled) }
  })
}
export function catalogStartingPrice(offers: CatalogPlan[]) {
  const plans = catalogSubscriptionPlans(offers)
  const available = plans.filter(p => p.enabled && p.price !== null)
  // Keep configured prices visible when the whole shop is paused; status is shown separately.
  const prices = (available.length ? available : plans.filter(p => p.price !== null)).map(p => p.price as number)
  return prices.length ? Math.min(...prices) : null
}

export function catalogOfferSummary(offers: readonly CatalogPlan[]) {
  const enabled = offers.filter(offer => offer.enabled).sort((a, b) => a.price_cents - b.price_cents)
  if (enabled.length === 0) return { lowest: undefined, stock: null }

  const lowest = enabled.find(offer => offer.stock == null || offer.stock > 0) ?? enabled[0]
  let stock = 0
  for (const offer of enabled) {
    if (offer.stock == null) return { lowest, stock: null }
    stock += offer.stock
  }
  return { lowest, stock }
}

export function formatCatalogPrice(price: number) { return Number.isInteger(price) ? String(price) : price.toFixed(2) }
export type DisplaySubscriptionPlan = ReturnType<typeof catalogSubscriptionPlans>[number]
