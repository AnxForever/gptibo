import test from 'node:test'
import assert from 'node:assert/strict'
import { generateKeyPairSync } from 'node:crypto'
import { customerFixture } from './customer-fixture.ts'
import { configuration, deliveryValue, usdMicros } from '../worker/canboso/client.ts'
import { fulfillCanboso, reconcileCanboso } from '../worker/canboso/service.ts'
import { applyPaymentResult, findPayment } from '../worker/payments/service.ts'

type Context = Parameters<Parameters<typeof test>[1]>[0]
const keys = generateKeyPairSync('rsa', { modulusLength: 2048 })
const account = { user: 'buyer@example.test', password: 'fixture-password', verifyEmail: 'FIXTURE2FA', expiryText: '2027-01-01' }
async function setup(t: Context) {
  const s = await customerFixture(); t.after(() => s.db.close())
  Object.assign(s.env, { ORDER_TESTING_ENABLED: 'false', EMAIL_PRODUCTS_ENABLED: 'true', RESEND_API_KEY: 'mock-mail-key', RESEND_FROM: 'Anx <delivery@example.test>', PAYMENT_NOTIFY_ORIGIN: 'https://shop.example.invalid', ALIPAY_APP_ID: '2026000000000000', ALIPAY_SELLER_ID: '2088000000000000', ALIPAY_APP_PRIVATE_KEY: keys.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(), ALIPAY_PUBLIC_KEY: keys.publicKey.export({ type: 'spki', format: 'pem' }).toString(), CANBOSO_API_BASE: 'https://canboso.example.invalid', CANBOSO_KEY4_API_KEY: 'tgb_0123456789abcdef0123456789abcdef01234567', CANBOSO_CHECKOUT_ENABLED: 'true', CANBOSO_CNY_PER_USD: '6.7' })
  const state = { posts: [] as { key: string | null; body: string }[], mails: [] as { key: string | null; body: string }[], history: 0, initialPending: false, historyCompleted: false, completedWithoutAccounts: false, losePost: false, loseMail: false, stock: 10, price: 8.42, mismatch: false }
  t.mock.method(globalThis, 'fetch', async (url: string | URL | Request, options: RequestInit) => {
    const headers = new Headers(options.headers)
    if (String(url) === 'https://api.resend.com/emails') {
      state.mails.push({ key: headers.get('Idempotency-Key'), body: String(options.body) })
      if (state.loseMail) throw new Error('lost mail')
      return Response.json({ id: 'mail_canboso' })
    }
    assert.match(String(url), /^https:\/\/canboso\.example\.invalid\/api\/v2\/telegram-buyer\//)
    assert.equal(headers.get('x-buyer-key'), s.env.CANBOSO_KEY4_API_KEY); assert.equal(options.redirect, 'manual')
    if (String(url).endsWith('/products')) return Response.json({ success: true, products: [{ productId: '6b12e18ba66bb00aee45a665', name: 'ChatGPT Plus', productType: 'account', price: { amount: state.price, currency: 'USD' }, availability: { available: state.stock } }] })
    if (String(url).endsWith('/purchase')) {
      state.posts.push({ key: headers.get('Idempotency-Key'), body: String(options.body) })
      if (state.losePost) throw new Error('lost purchase response')
      const pending = state.initialPending && state.posts.length === 1
      const empty = state.completedWithoutAccounts && state.posts.length === 1
      return Response.json({ success: true, order: { orderCode: state.mismatch ? 'ORDEROTHER' : 'ORDERA1B2', status: pending ? 'pending' : 'completed', productId: '6b12e18ba66bb00aee45a665', quantity: 1, payment: { amount: 8.42, currency: 'USD' }, delivery: { accounts: pending || empty ? [] : [account] } } })
    }
    assert.ok(String(url).includes('/orders?orderCode=ORDERA1B2'))
    state.history++
    return Response.json({ success: true, orders: [{ orderCode: 'ORDERA1B2', status: state.historyCompleted ? 'completed' : 'pending', quantity: 1, payment: { amount: 8.42, currency: 'USD' }, delivery: { accounts: [] } }] })
  })
  const buyer = (await s.request('/api/orders/client', {})).headers.get('set-cookie')!.split(';')[0]
  const create = () => s.request('/api/orders', { key: crypto.randomUUID(), plan: 'chatgpt-plus-1m', expectedPrice: 13000, email: 'customer@example.test' }, buyer)
  const response = await create(); assert.equal(response.status, 201, await response.clone().text())
  const order = (await response.json()).order
  async function pay() {
    s.db.prepare("INSERT INTO payments(order_id,provider,account,amount_cents,expires_at,created_at,updated_at) SELECT id,'alipay',?,price_cents,?,?,? FROM orders WHERE id=? ON CONFLICT DO NOTHING").run(s.env.ALIPAY_APP_ID!, Date.now() + 60000, Date.now(), Date.now(), order.id)
    await applyPaymentResult(s.env, (await findPayment(s.env, order.id))!, { orderId: order.id, amountCents: 13000, status: 'paid', tradeNo: 'trade_canboso' })
  }
  const ready = () => s.db.prepare('UPDATE canboso_orders SET next_check_at=0 WHERE order_id=?').run(order.id)
  const view = async () => (await (await s.request('/api/orders/' + order.id, undefined, buyer)).json()).order
  return { ...s, state, buyer, order, create, pay, ready, view }
}

test('Canboso configuration and credential rendering reject unsafe values', () => {
  assert.equal(usdMicros(8.42), 8420000)
  assert.throws(() => usdMicros(8.4200001))
  assert.match(deliveryValue(account), /2FA 密钥：FIXTURE2FA/)
  assert.throws(() => deliveryValue({ user: 'buyer@example.test', password: 'bad\nvalue' }))
  assert.throws(() => configuration({ CANBOSO_API_BASE: 'http://canboso.example.invalid', CANBOSO_KEY4_API_KEY: 'tgb_0123456789abcdef0123456789abcdef01234567' } as never))
})

test('paid ChatGPT Plus purchases immediately, exposes the account and emails the same value', async t => {
  const s = await setup(t)
  await s.pay(); await s.pay()
  const result = await s.view()
  assert.equal(result.status, 'success'); assert.equal(result.delivery.automatic, true); assert.match(result.delivery.value, /FIXTURE2FA/)
  assert.equal(s.state.posts.length, 1); assert.equal(s.state.mails.length, 1)
  const mail = JSON.parse(s.state.mails[0].body); assert.deepEqual(mail.to, ['customer@example.test']); assert.ok(mail.text.includes(result.delivery.value))
  const row = s.db.prepare('SELECT actual_usd_micros,actual_usd_cents,actual_cost_cents,supplier_account FROM canboso_orders WHERE order_id=?').get(s.order.id)!
  assert.equal(row.actual_usd_micros, 8420000); assert.equal(row.actual_usd_cents, 842); assert.equal(row.actual_cost_cents, 5641); assert.equal(row.supplier_account, 'key4')
  assert.equal(s.db.prepare('SELECT cost_cents FROM accounting_candidates WHERE order_id=?').get(s.order.id)!.cost_cents, 5641)
  assert.equal(s.db.prepare('SELECT stock FROM catalog_plans WHERE id=?').get('chatgpt-plus-1m')!.stock, 0)
  assert.equal(s.db.prepare('SELECT procurement_kind FROM orders WHERE id=?').get(s.order.id)!.procurement_kind, 'canboso')
  assert.doesNotMatch(JSON.stringify(s.db.prepare('SELECT * FROM order_events').all()), /FIXTURE2FA|fixture-password|tgb_/)
})

test('pending purchase polls history and recovers credentials with the original key', async t => {
  const s = await setup(t); s.state.initialPending = true
  await s.pay()
  assert.equal((await s.view()).delivery.value, undefined); assert.equal(s.state.posts.length, 1)
  const row = s.db.prepare('SELECT state,next_check_at FROM canboso_orders WHERE order_id=?').get(s.order.id)!
  assert.equal(row.state, 'pending'); assert.ok(Number(row.next_check_at) > Date.now() + 5000)
  s.state.initialPending = false; s.state.historyCompleted = true; s.ready(); await reconcileCanboso(s.env)
  assert.equal(s.state.history, 1); assert.equal(s.state.posts.length, 2); assert.deepEqual(s.state.posts[0], s.state.posts[1])
  assert.equal((await s.view()).status, 'success'); assert.equal(s.state.mails.length, 1)
})

test('a lost initial purchase response replays the frozen receipt instead of stranding the order', async t => {
  const s = await setup(t); s.state.losePost = true
  await s.pay(); assert.equal(s.state.posts.length, 1)
  const row = s.db.prepare('SELECT attempted_at,supplier_order,state FROM canboso_orders WHERE order_id=?').get(s.order.id)!
  assert.ok(row.attempted_at); assert.equal(row.supplier_order, null); assert.equal(row.state, 'unknown')
  s.state.losePost = false; s.ready(); await reconcileCanboso(s.env)
  assert.equal(s.state.posts.length, 2); assert.deepEqual(s.state.posts[0], s.state.posts[1]); assert.equal((await s.view()).status, 'success')
})

test('completed history without credentials defers and then replays the same purchase', async t => {
  const s = await setup(t); s.state.completedWithoutAccounts = true
  await s.pay(); assert.equal((await s.view()).delivery.value, undefined)
  const row = s.db.prepare('SELECT state,next_check_at FROM canboso_orders WHERE order_id=?').get(s.order.id)!
  assert.equal(row.state, 'pending'); assert.ok(Number(row.next_check_at) > Date.now() + 5000)
  s.state.completedWithoutAccounts = false; s.state.historyCompleted = true; s.ready(); await reconcileCanboso(s.env)
  assert.equal(s.state.posts.length, 2); assert.deepEqual(s.state.posts[0], s.state.posts[1]); assert.equal((await s.view()).status, 'success')
})

test('email timeout keeps page delivery usable and retries immutable mail without another purchase', async t => {
  const s = await setup(t); s.state.loseMail = true; await s.pay()
  assert.equal((await s.view()).delivery.status, 'unknown'); assert.ok((await s.view()).delivery.value)
  s.state.loseMail = false; s.ready(); await reconcileCanboso(s.env)
  assert.equal(s.state.posts.length, 1); assert.equal(s.state.mails.length, 2); assert.deepEqual(s.state.mails[0], s.state.mails[1]); assert.equal((await s.view()).status, 'success')
})

test('unpaid, blocked, refunded and test orders never purchase; stock and price fail closed', async t => {
  const s = await setup(t)
  await fulfillCanboso(s.env, s.order.id); assert.equal(s.state.posts.length, 0)
  for (const [field, value] of [['refund_hold', 1], ['refunded_cents', 1], ['redemption_blocked', 1], ['is_test', 1]] as const) {
    s.db.prepare(`UPDATE orders SET status='session',payment_status='paid',${field}=? WHERE id=?`).run(value, s.order.id)
    await fulfillCanboso(s.env, s.order.id)
    s.db.prepare(`UPDATE orders SET payment_status='unpaid',${field}=0 WHERE id=?`).run(s.order.id)
  }
  assert.equal(s.state.posts.length, 0)
  s.state.stock = 0; assert.equal((await s.create()).status, 409)
  s.state.stock = 10; s.state.price = 9.01; assert.equal((await s.create()).status, 409)
})

test('credential rotation and manual substitution cannot replace an automatic purchase', async t => {
  const s = await setup(t); s.state.initialPending = true; await s.pay(); s.ready()
  s.env.CANBOSO_KEY4_API_KEY = 'tgb_ffffffffffffffffffffffffffffffffffffffff'
  await assert.rejects(fulfillCanboso(s.env, s.order.id), /采购凭据已变化/)
  const order = await s.view()
  assert.equal((await s.request(`/api/admin/orders/${order.id}/delivery`, { action: 'save', orderVersion: order.version, version: -1, value: 'replacement', instructions: 'new' }, s.admin)).status, 409)
})
