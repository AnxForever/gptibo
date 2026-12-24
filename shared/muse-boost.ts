export const MUSE_BOOST_MIN_B = 1
export const MUSE_BOOST_MAX_B = 30
export const MUSE_BOOST_PRICE_CENTS_PER_B = 50

export function museBoostQuantity(plan: string): number | null {
  const match = /^muse-boost-([1-9]|[12][0-9]|30)b$/.exec(plan)
  return match ? Number(match[1]) : null
}

export function isMuseBoostPlan(plan: string) {
  return museBoostQuantity(plan) !== null
}

export function museBoostPlanId(quantityB: number) {
  return `muse-boost-${quantityB}b`
}

export function museBoostPriceCents(quantityB: number) {
  return quantityB * MUSE_BOOST_PRICE_CENTS_PER_B
}

export function validMuseInviteCode(code: string) {
  return /^[A-Za-z0-9]{6}$/.test(code)
}
