export type PollingOrder = {
  mode?: string
  status: string
  paymentStatus?: string
  startedAt?: number | null
  createdAt: number
}

// Paid orders get a short, visible-only polling window so verified credentials
// appear promptly without keeping a fast loop running for stalled suppliers.
export function orderPollingPeriod(orders: PollingOrder[], page: string, now = Date.now()): number {
  const active = orders.filter(order => order.mode === 'live' && (
    order.status === 'session' || order.status === 'processing' ||
    (order.status === 'pending' && order.paymentStatus === 'paid')
  ))
  if (active.some(order => now - (order.startedAt ?? order.createdAt) < 120000)) return 1000
  if (active.length > 0) return 5000
  if (orders.some(order => order.mode === 'live' && order.status === 'pending' && order.paymentStatus === 'unpaid')) return 5000
  if (orders.some(order => order.status === 'processing')) return 1500
  return page === 'orders' ? 15000 : 30000
}
