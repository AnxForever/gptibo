import test from 'node:test'
import assert from 'node:assert/strict'
import { generateKeyPairSync } from 'node:crypto'
import { customerFixture } from './customer-fixture.ts'
import { actualCost, validateProduct } from '../worker/muse_supplier/client.ts'
import { fulfillMuseSupplier, reconcileMuseSupplier } from '../worker/muse_supplier/service.ts'
import { applyPaymentResult, findPayment } from '../worker/payments/service.ts'

type Context = Parameters<Parameters<typeof test>[1]>[0]
const keys = generateKeyPairSync('rsa', { modulusLength: 2048 })
const value = 'fixture@example.test\nfixture-mail-password\nfixture-account-password\nhttps://mail.example.test/inbox'
async function setup(t: Context, state: { loseCreate?: boolean; mismatch?: boolean; refund?: boolean; badValue?: boolean; balance?: number; stock?: number; price?: number } = {}) {
  const s = await customerFixture(); t.after(() => s.db.close())
  Object.assign(s.env, {
    ORDER_TESTING_ENABLED: 'false', EMAIL_PRODUCTS_ENABLED: 'true', RESEND_API_KEY: 'mock-mail-key', RESEND_FROM: 'Anx <delivery@example.test>', PAYMENT_NOTIFY_ORIGIN: 'https://shop.example.invalid',
    ALIPAY_APP_ID: '2026000000000000', ALIPAY_SELLER_ID: '2088000000000000', ALIPAY_APP_PRIVATE_KEY: keys.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(), ALIPAY_PUBLIC_KEY: keys.publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    MUSE_SUPPLIER_API_BASE: 'https://muse.example.invalid', MUSE_SUPPLIER_API_KEY: 'mock-muse-key', MUSE_SUPPLIER_PRODUCTS: JSON.stringify({ 'muse-1b': 'upstream-muse-1b' }), MUSE_SUPPLIER_CHECKOUT_ENABLED: 'true', MUSE_SUPPLIER_CNY_PER_USD: '7.1',
  })
  s.db.prepare("UPDATE catalog_plans SET enabled=1,price_cents=990 WHERE id='muse-1b'").run()
  const fixture = { loseCreate: true, mismatch: false, refund: false, badValue: false, balance: 100000, stock: 10, price: 2500, ...state }
  const calls = { posts: 0, queries: 0, mails: 0 }
  t.mock.method(globalThis, 'fetch', async (url: string | URL | Request, options: RequestInit) => {
    const headers = new Headers(options.headers)
    if (String(url) === 'https://api.resend.com/emails') { calls.mails++; return Response.json({ id: 'mail_muse' }) }
    assert.match(String(url), /^https:\/\/muse\.example\.invalid\/api\//)
    assert.equal(headers.get('X-API-Key'), 'mock-muse-key'); assert.equal(options.redirect, 'manual')
    if (String(url).endsWith('/products')) return Response.json({ success: true, products: [{ id: 'upstream-muse-1b', name: 'Muse AI 1B', price: fixture.price, stock: fixture.stock, format: 'text' }], usdt_rate: 26000 })
    if (String(url).endsWith('/wallet/balance')) return Response.json({ success: true, balance: fixture.balance })
    if (String(url).endsWith('/orders?limit=20')) return Response.json({ success: true, orders: [{ order_id: 'muse-order-1', product_name: 'Muse AI 1B', quantity: 1, total_price: 2500, status: fixture.refund ? 'refunded' : 'completed' }] })
    if (String(url).endsWith('/orders')) {
      calls.posts++
      assert.equal(headers.get('Idempotency-Key'), null)
      assert.deepEqual(JSON.parse(String(options.body)), { product_id: 'upstream-muse-1b', quantity: 1 })
      if (fixture.loseCreate) throw new Error('lost response after supplier accepted purchase')
      return Response.json({ success: true, order_id: 'muse-order-1', product_id: 'upstream-muse-1b', quantity: 1, total_price: 2500, status: fixture.mismatch ? 'pending' : 'completed', items: fixture.mismatch ? [] : [fixture.badValue ? 'javascript:alert(1)' : value], items_count: fixture.mismatch ? 0 : 1, refunded: fixture.refund ? 2500 : 0 })
    }
    assert.ok(String(url).endsWith('/orders/muse-order-1'))
    calls.queries++
    return Response.json({ success: true, order: { order_id: fixture.mismatch ? 'other-order' : 'muse-order-1', product_id: 'upstream-muse-1b', quantity: 1, total_price: 2500, status: fixture.refund ? 'refunded' : 'completed', items: [fixture.badValue ? 'javascript:alert(1)' : value], refunded: fixture.refund ? 2500 : 0 } })
  })
  const buyer = (await s.request('/api/orders/client', {})).headers.get('set-cookie')!.split(';')[0]
  const created = await s.request('/api/orders', { key: crypto.randomUUID(), plan: 'muse-1b', expectedPrice: 990, email: 'customer@example.test' }, buyer)
  assert.equal(created.status, 201, await created.clone().text())
  const order = (await created.json()).order
  async function pay() {
    s.db.prepare("INSERT INTO payments(order_id,provider,account,amount_cents,expires_at,created_at,updated_at) SELECT id,'alipay',?,price_cents,?,?,? FROM orders WHERE id=? ON CONFLICT DO NOTHING").run(s.env.ALIPAY_APP_ID!, Date.now() + 60000, Date.now(), Date.now(), order.id)
    await applyPaymentResult(s.env, (await findPayment(s.env, order.id))!, { orderId: order.id, amountCents: 990, status: 'paid', tradeNo: 'trade_muse' })
  }
  const ready = () => s.db.prepare('UPDATE muse_supplier_orders SET next_check_at=0 WHERE order_id=?').run(order.id)
  const view = async () => (await (await s.request('/api/orders/' + order.id, undefined, buyer)).json()).order
  return { ...s, fixture, calls, buyer, order, pay, ready, view }
}

test('Muse product and cost validation rejects changed goods and preserves micro-USDT precision', () => {
  const product = { id: 'upstream-muse-1b', name: 'Muse AI 1B', price: 2500, stock: 1, format: 'text' }
  assert.equal(validateProduct([product], product.id, 2500), product)
  assert.throws(() => validateProduct([{ ...product, format: 'redeem' }], product.id, 2500), /交付格式/)
  assert.throws(() => validateProduct([{ ...product, price: 2501 }], product.id, 2500), /价格/)
  assert.throws(() => validateProduct([{ ...product, stock: 0 }], product.id, 2500), /缺货/)
  assert.deepEqual(actualCost(2500, 26000, 7.1), { micros: 96154, cents: 10, cost: 68 })
})

test('lost Muse create is never replayed and an admin-attached supplier ID recovers one delivery', async t => {
  const s = await setup(t)
  await s.pay(); await reconcileMuseSupplier(s.env); s.ready(); await reconcileMuseSupplier(s.env)
  assert.equal(s.calls.posts, 1); assert.equal(s.calls.queries, 0); assert.equal(s.calls.mails, 0)
  assert.equal((await s.view()).status, 'processing')
  const current = await s.view()
  const adminView = await (await s.request(`/api/admin/orders/${s.order.id}/muse_supplier`, undefined, s.admin)).json()
  assert.equal(adminView.purchase.state, 'unknown'); assert.equal(adminView.purchase.recentOrders.length, 1)
  const attached = await s.request(`/api/admin/orders/${s.order.id}/muse_supplier`, { action: 'attach-order', confirmed: true, supplierOrder: 'muse-order-1', note: '已核对商品、数量、金额和交付内容', orderVersion: current.version, updatedAt: adminView.purchase.updatedAt }, s.admin)
  assert.equal(attached.status, 200, await attached.clone().text())
  s.ready(); await reconcileMuseSupplier(s.env)
  assert.equal((await s.view()).status, 'success'); assert.equal((await s.view()).delivery.value, value)
  assert.equal(s.calls.posts, 1); assert.equal(s.calls.queries, 1); assert.equal(s.calls.mails, 1)
  const row = s.db.prepare('SELECT actual_vnd,actual_usd_micros,actual_usd_cents,actual_cost_cents FROM muse_supplier_orders WHERE order_id=?').get(s.order.id)!
  assert.equal(row.actual_vnd, 2500); assert.equal(row.actual_usd_micros, 96154); assert.equal(row.actual_usd_cents, 10); assert.equal(row.actual_cost_cents, 68)
  assert.equal(s.db.prepare('SELECT cost_cents FROM accounting_candidates WHERE order_id=?').get(s.order.id)!.cost_cents, 68)
  s.ready(); await fulfillMuseSupplier(s.env, s.order.id)
  assert.equal(s.calls.posts, 1); assert.equal(s.calls.queries, 1); assert.equal(s.calls.mails, 1)
})

test('Muse mismatched or refunded supplier receipts never deliver and never trigger a second purchase', async t => {
  const s = await setup(t, { loseCreate: false, mismatch: true })
  await s.pay()
  const pending = s.db.prepare('SELECT state,supplier_order,attempted_at,lease_until,next_check_at FROM muse_supplier_orders WHERE order_id=?').get(s.order.id)!
  assert.equal(pending.state, 'pending'); assert.equal(pending.supplier_order, 'muse-order-1'); assert.ok(pending.attempted_at)
  s.ready(); await reconcileMuseSupplier(s.env)
  assert.equal(s.calls.posts, 1); assert.equal(s.calls.queries, 1); assert.equal((await s.view()).delivery.value, undefined)
  s.fixture.mismatch = false; s.fixture.refund = true; s.ready(); await reconcileMuseSupplier(s.env)
  assert.equal(s.calls.posts, 1); assert.equal(s.calls.queries, 2); assert.equal(s.calls.mails, 0)
  assert.equal((await s.view()).status, 'failed')
})

test('Muse insufficient wallet fails before the only allowed purchase submission', async t => {
  const low = await setup(t, { balance: 2499 })
  await low.pay(); assert.equal(low.calls.posts, 0); assert.equal((await low.view()).delivery.value, undefined)
})

test('Pakai Muse boost uses the buyer invite code and delivers the completed job', async t => {
  const s = await customerFixture(); t.after(() => s.db.close())
  Object.assign(s.env, {
    ORDER_TESTING_ENABLED: 'false', EMAIL_PRODUCTS_ENABLED: 'true', RESEND_API_KEY: 'mock-mail-key', RESEND_FROM: 'Anx <delivery@example.test>', PAYMENT_NOTIFY_ORIGIN: 'https://shop.example.invalid',
    ALIPAY_APP_ID: '2026000000000000', ALIPAY_SELLER_ID: '2088000000000000', ALIPAY_APP_PRIVATE_KEY: keys.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(), ALIPAY_PUBLIC_KEY: keys.publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    MUSE_SUPPLIER_API_BASE: 'https://pakai.example.invalid/api/v1', MUSE_SUPPLIER_API_KEY: 'mock-pakai-key', MUSE_SUPPLIER_PRODUCTS: JSON.stringify({ 'muse-boost-1b': 'BOOST_1B' }), MUSE_SUPPLIER_CHECKOUT_ENABLED: 'true', MUSE_SUPPLIER_CNY_PER_USD: '7.1', MUSE_SUPPLIER_PROVIDER: 'pakai', MUSE_SUPPLIER_VND_PER_USD: '26000',
  })
  const calls = { boosts: 0, polls: 0, mails: 0 }
  let boostPayload: Record<string, unknown> = {}
  t.mock.method(globalThis, 'fetch', async (url: string | URL | Request, options: RequestInit) => {
    const headers = new Headers(options.headers)
    if (String(url) === 'https://api.resend.com/emails') { calls.mails++; return Response.json({ id: 'mail_boost' }) }
    assert.equal(headers.get('Authorization'), 'Bearer mock-pakai-key')
    if (String(url).endsWith('/rates')) return Response.json({ ok: true, data: { idrPerUsd: 20000, tokenTiers: [[1, 29, 750], [30, 30, 650]], museAccounts: {} } })
    if (String(url).endsWith('/account/balance')) return Response.json({ ok: true, data: { availableRp: 100000 } })
    if (String(url).endsWith('/muse-tokens/boost')) {
      calls.boosts++
      boostPayload = JSON.parse(String(options.body))
      assert.equal(boostPayload.code, 'ABC123'); assert.equal(boostPayload.quantityB, 1); assert.match(String(boostPayload.idempotencyKey), /^pakai-boost-/)
      return Response.json({ ok: true, data: { boost: { jobId: 'boost-job-1', status: 'running', quantityB: 1, reservedRp: 750, code: 'ABC123' } } })
    }
    assert.ok(String(url).endsWith('/orders/boost-job-1'))
    calls.polls++
    return Response.json({ ok: true, data: { kind: 'MUSE_TOKEN', boost: { id: 'boost-job-1', quantityB: 1, status: 'done', code: 'ABC123', failureReason: null } } })
  })
  const buyer = (await s.request('/api/orders/client', {})).headers.get('set-cookie')!.split(';')[0]
  const created = await s.request('/api/orders', { key: crypto.randomUUID(), plan: 'muse-boost-1b', expectedPrice: 50, email: 'customer@example.test', inviteCode: 'ABC123' }, buyer)
  assert.equal(created.status, 201, await created.clone().text())
  const order = (await created.json()).order
  s.db.prepare("INSERT INTO payments(order_id,provider,account,amount_cents,expires_at,created_at,updated_at) SELECT id,'alipay',?,price_cents,?,?,? FROM orders WHERE id=? ON CONFLICT DO NOTHING").run(s.env.ALIPAY_APP_ID!, Date.now() + 60000, Date.now(), Date.now(), order.id)
  await applyPaymentResult(s.env, (await findPayment(s.env, order.id))!, { orderId: order.id, amountCents: 50, status: 'paid', tradeNo: 'trade_boost' })
  await reconcileMuseSupplier(s.env)
  s.db.prepare('UPDATE muse_supplier_orders SET next_check_at=0 WHERE order_id=?').run(order.id)
  await reconcileMuseSupplier(s.env)
  const view = (await (await s.request('/api/orders/' + order.id, undefined, buyer)).json()).order
  assert.equal(view.status, 'success'); assert.match(view.delivery.value, /ABC123/); assert.match(view.delivery.value, /1B/)
  assert.deepEqual(calls, { boosts: 1, polls: 1, mails: 1 })
})

test('Muse CNY 0.50 checkout blocks when live cost leaves less than CNY 0.10 margin', async t => {
  const s = await customerFixture(); t.after(() => s.db.close())
  Object.assign(s.env, {
    ORDER_TESTING_ENABLED: 'false', EMAIL_PRODUCTS_ENABLED: 'true', RESEND_API_KEY: 'mock-mail-key', RESEND_FROM: 'Anx <delivery@example.test>', PAYMENT_NOTIFY_ORIGIN: 'https://shop.example.invalid',
    ALIPAY_APP_ID: '2026000000000000', ALIPAY_SELLER_ID: '2088000000000000', ALIPAY_APP_PRIVATE_KEY: keys.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(), ALIPAY_PUBLIC_KEY: keys.publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    MUSE_SUPPLIER_API_BASE: 'https://muse.example.invalid', MUSE_SUPPLIER_API_KEY: 'mock-muse-key', MUSE_SUPPLIER_PRODUCTS: JSON.stringify({ 'muse-1b': 'upstream-muse-1b' }), MUSE_SUPPLIER_CHECKOUT_ENABLED: 'true', MUSE_SUPPLIER_CNY_PER_USD: '7.1',
  })
  s.db.prepare("UPDATE catalog_plans SET enabled=1,price_cents=50 WHERE id='muse-1b'").run()
  t.mock.method(globalThis, 'fetch', async (url: string | URL | Request) => {
    assert.match(String(url), /^https:\/\/muse\.example\.invalid\/api\//)
    if (String(url).endsWith('/products')) return Response.json({ success: true, products: [{ id: 'upstream-muse-1b', name: 'Muse AI 1B', price: 2500, stock: 10, format: 'text' }], usdt_rate: 26000 })
    throw new Error('unexpected supplier call')
  })
  const buyer = (await s.request('/api/orders/client', {})).headers.get('set-cookie')!.split(';')[0]
  const response = await s.request('/api/orders', { key: crypto.randomUUID(), plan: 'muse-1b', expectedPrice: 50, email: 'customer@example.test' }, buyer)
  assert.equal(response.status, 409, await response.clone().text())
})
