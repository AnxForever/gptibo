export const MUSE_BOOST_PLANS = {
  'muse-boost-1b': { quantityB: 1, productId: 'BOOST_1B', name: '1B Token 代充', price: 0.5 },
  'muse-boost-5b': { quantityB: 5, productId: 'BOOST_5B', name: '5B Token 代充', price: 2.5 },
  'muse-boost-10b': { quantityB: 10, productId: 'BOOST_10B', name: '10B Token 代充', price: 5 },
  'muse-boost-30b': { quantityB: 30, productId: 'BOOST_30B', name: '30B Token 代充', price: 15 },
} as const

export type MuseBoostPlan = keyof typeof MUSE_BOOST_PLANS

export function isMuseBoostPlan(plan: string): plan is MuseBoostPlan {
  return Object.hasOwn(MUSE_BOOST_PLANS, plan)
}

export function validMuseInviteCode(code: string) {
  return /^[A-Za-z0-9]{6}$/.test(code)
}
