import test from 'node:test'
import assert from 'node:assert/strict'
import { generateKeyPairSync } from 'node:crypto'
import { customerFixture } from './customer-fixture.ts'
import { applyPaymentResult, findPayment } from '../worker/payments/service.ts'
import { fulfillInventory, reconcileInventory } from '../worker/inventory.ts'
import { inventoryCheckoutEnabled, inventoryPaymentEnabled, normalizeInventoryPayload } from '../worker/inventory.ts'

type Context = Parameters<Parameters<typeof test>[1]>[0]
const keys = generateKeyPairSync('rsa', { modulusLength: 2048 })
const plan = 'adobe-creative-cloud-1m'
const value = 'fixture@example.test\nfixture-password\nhttps://example.test/adobe-fixture'

async function setup(t: Context) {
  const s = await customerFixture(); t.after(() => s.db.close())
  Object.assign(s.env, { ORDER_TESTING_ENABLED: 'false', EMAIL_PRODUCTS_ENABLED: 'true', RESEND_API_KEY: 'mock-mail-key', RESEND_FROM: 'Anx <delivery@example.test>', PAYMENT_NOTIFY_ORIGIN: 'https://shop.example.invalid', ALIPAY_APP_ID: '2026000000000000', ALIPAY_SELLER_ID: '2088000000000000', ALIPAY_APP_PRIVATE_KEY: keys.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(), ALIPAY_PUBLIC_KEY: keys.publicKey.export({ type: 'spki', format: 'pem' }).toString(), AUTH_SECRET: 'ab'.repeat(32) })
  const state = { mails: [] as { key: string | null; body: string }[], loseMail: false }
  t.mock.method(globalThis, 'fetch', async (url: string | URL | Request, options: RequestInit) => {
    assert.equal(String(url), 'https://api.resend.com/emails')
    state.mails.push({ key: new Headers(options.headers).get('Idempotency-Key'), body: String(options.body) })
    if (state.loseMail) throw new Error('lost mail response')
    return Response.json({ id: 'mail_inventory' })
  })
  const buyer = (await s.request('/api/orders/client', {})).headers.get('set-cookie')!.split(';')[0]
  const importValues = async (values: unknown[]) => s.request('/api/admin/inventory', { plan, values, note: 'fixture import' }, s.admin)
  const enable = async () => { s.db.prepare('UPDATE catalog_plans SET enabled=1 WHERE id=?').run(plan) }
  const create = () => s.request('/api/orders', { key: crypto.randomUUID(), plan, expectedPrice: 10000, email: 'customer@example.test' }, buyer)
  const view = async (id: string) => (await (await s.request('/api/orders/' + id, undefined, buyer)).json()).order
  const pay = async (id: string) => {
    s.db.prepare("INSERT INTO payments(order_id,provider,account,amount_cents,expires_at,created_at,updated_at) SELECT id,'alipay',?,price_cents,?,?,? FROM orders WHERE id=? ON CONFLICT DO NOTHING").run(s.env.ALIPAY_APP_ID!, Date.now() + 60000, Date.now(), Date.now(), id)
    await applyPaymentResult(s.env, (await findPayment(s.env, id))!, { orderId: id, amountCents: 10000, status: 'paid', tradeNo: 'trade_inventory' })
  }
  return { ...s, state, buyer, importValues, enable, create, view, pay }
}

test('inventory import normalizes multiline values, deduplicates and never exposes plaintext', async t => {
  const s = await setup(t)
  assert.equal(normalizeInventoryPayload('a\r\nb\rc\td'), 'a\nb\nc\td')
  assert.throws(() => normalizeInventoryPayload('bad\u0001value'))
  assert.throws(() => normalizeInventoryPayload('x'.repeat(8193)))
  const response = await s.importValues([value.replaceAll('\n', '\r\n'), value, 'second@example.test\nsecond-password'])
  assert.equal(response.status, 200, await response.clone().text()); assert.deepEqual(await response.json(), { imported: 2 })
  const list = await s.request('/api/admin/inventory', undefined, s.admin)
  const listed = await list.json()
  assert.equal(listed.plans[0].available, 2); assert.equal(listed.items.length, 2)
  assert.doesNotMatch(JSON.stringify(listed), /fixture-password|second-password|credential_ciphertext|credential_fingerprint/)
  const stored = s.db.prepare('SELECT credential_ciphertext,credential_fingerprint FROM inventory_items').all() as { credential_ciphertext: Uint8Array; credential_fingerprint: string }[]
  assert.equal(stored.length, 2)
  for (const row of stored) {
    assert.ok(row.credential_ciphertext instanceof Uint8Array)
    assert.doesNotMatch(Buffer.from(row.credential_ciphertext).toString('utf8'), /fixture-password|second-password/)
    assert.notEqual(row.credential_fingerprint, value)
  }
  assert.doesNotMatch(JSON.stringify(s.db.prepare('SELECT * FROM admin_audit').all()), /fixture-password|second-password/)
  assert.equal(s.db.prepare('SELECT stock FROM catalog_plans WHERE id=?').get(plan)!.stock, 2)
  assert.equal((await s.importValues([value])).status, 200)
  assert.deepEqual(await (await s.importValues([value])).json(), { imported: 0 })
  assert.equal((await s.importValues(['bad\u0000value'])).status, 400)
  assert.equal((await s.importValues(['x'.repeat(8193)])).status, 400)
  assert.equal((await s.importValues(Array.from({ length: 51 }, () => value))).status, 400)
  assert.equal((await s.request('/api/admin/inventory', { plan, values: [value], note: 'missing key' }, s.admin)).status, 200)
  s.env.AUTH_SECRET = 'invalid'
  assert.equal((await s.importValues(['new-password'])).status, 503)
  assert.equal(await inventoryCheckoutEnabled(s.env), false)
  assert.equal(inventoryPaymentEnabled(s.env), false)
})

test('checkout reserves atomically, paid fulfillment sends once and stock cannot oversell', async t => {
  const s = await setup(t)
  await s.importValues([value, 'second@example.test\nsecond-password']); await s.enable()
  assert.equal(await inventoryCheckoutEnabled(s.env), true)
  const first = await s.create(); assert.equal(first.status, 201, await first.clone().text())
  const second = await s.create(); assert.equal(second.status, 201, await second.clone().text())
  assert.equal((await s.create()).status, 409)
  const firstOrder = (await first.json()).order, secondOrder = (await second.json()).order
  assert.equal(firstOrder.procurementKind, undefined)
  assert.equal(s.db.prepare('SELECT procurement_kind FROM orders WHERE id=?').get(firstOrder.id)!.procurement_kind, 'inventory')
  assert.equal(s.db.prepare("SELECT COUNT(*) n FROM inventory_items WHERE state='reserved'").get()!.n, 2)
  assert.equal(s.db.prepare('SELECT stock FROM catalog_plans WHERE id=?').get(plan)!.stock, 0)
  assert.equal(await inventoryCheckoutEnabled(s.env), false)
  assert.equal(inventoryPaymentEnabled(s.env), true)
  await s.pay(firstOrder.id); await s.pay(firstOrder.id); await fulfillInventory(s.env, firstOrder.id)
  assert.equal(s.state.mails.length, 1)
  const result = await s.view(firstOrder.id)
  assert.equal(result.status, 'success'); assert.equal(result.delivery.automatic, true); assert.ok([value, 'second@example.test\nsecond-password'].includes(result.delivery.value))
  const mail = JSON.parse(s.state.mails[0].body)
  assert.deepEqual(mail.to, ['customer@example.test']); assert.ok(mail.text.includes(result.delivery.value)); assert.ok(mail.html.includes('<br'))
  assert.equal(s.db.prepare('SELECT state FROM inventory_items WHERE order_id=?').get(firstOrder.id)!.state, 'delivered')
  assert.equal(s.db.prepare('SELECT state FROM inventory_items WHERE order_id=?').get(secondOrder.id)!.state, 'reserved')
  const adminDelivery = await (await s.request(`/api/admin/orders/${firstOrder.id}/delivery`, undefined, s.admin)).json()
  assert.equal(adminDelivery.delivery.value, ''); assert.equal(adminDelivery.delivery.preview, null)
  assert.equal((await s.request(`/api/admin/orders/${firstOrder.id}/delivery`, { action: 'save', orderVersion: result.version, version: adminDelivery.delivery.version, value: 'replacement', instructions: 'replacement' }, s.admin)).status, 409)
  assert.doesNotMatch(JSON.stringify(s.db.prepare('SELECT * FROM order_events').all()), /fixture-password|second-password/)
  s.db.prepare("UPDATE orders SET status='cancelled' WHERE id=?").run(firstOrder.id)
  await reconcileInventory(s.env)
  assert.equal(s.db.prepare('SELECT state FROM inventory_items WHERE order_id=?').get(firstOrder.id)!.state, 'delivered')
})

test('duplicate fulfillment retries the same frozen draft and mail idempotency key', async t => {
  const s = await setup(t)
  await s.importValues([value]); await s.enable()
  const order = (await (await s.create()).json()).order
  s.state.loseMail = true; await s.pay(order.id)
  assert.equal(s.db.prepare("SELECT status FROM email_deliveries WHERE order_id=?").get(order.id)!.status, 'unknown')
  assert.equal(s.db.prepare('SELECT state FROM inventory_items WHERE order_id=?').get(order.id)!.state, 'allocated')
  const draft = s.db.prepare('SELECT request_key,value,mail_body FROM email_deliveries WHERE order_id=?').get(order.id)!
  s.state.loseMail = false; await s.view(order.id); await fulfillInventory(s.env, order.id); await fulfillInventory(s.env, order.id)
  assert.equal(s.state.mails.length, 2); assert.deepEqual(s.state.mails[0], s.state.mails[1])
  assert.equal(s.state.mails[0].key, 'membership-delivery/' + draft.request_key)
  assert.equal(s.db.prepare('SELECT state FROM inventory_items WHERE order_id=?').get(order.id)!.state, 'delivered')
  assert.equal((await s.view(order.id)).delivery.status, 'sent')
})

test('unpaid, unknown, test, refunded, blocked and held orders never allocate', async t => {
  const s = await setup(t)
  await s.importValues([value]); await s.enable()
  const order = (await (await s.create()).json()).order
  await fulfillInventory(s.env, order.id); await reconcileInventory(s.env)
  assert.equal(s.state.mails.length, 0); assert.equal(s.db.prepare('SELECT state FROM inventory_items WHERE order_id=?').get(order.id)!.state, 'reserved')
  for (const [field, value] of [['refund_hold', 1], ['refunded_cents', 1], ['redemption_blocked', 1], ['is_test', 1]] as const) {
    s.db.prepare(`UPDATE orders SET status='session',payment_status='paid',${field}=? WHERE id=?`).run(value, order.id)
    await fulfillInventory(s.env, order.id)
    assert.equal(s.state.mails.length, 0)
    s.db.prepare(`UPDATE orders SET payment_status='unpaid',${field}=0 WHERE id=?`).run(order.id)
  }
  s.db.prepare("UPDATE orders SET status='session',payment_status='paid' WHERE id=?").run(order.id)
  await reconcileInventory(s.env)
  assert.equal(s.db.prepare('SELECT state FROM inventory_items WHERE order_id=?').get(order.id)!.state, 'delivered')
})

test('cancellation and confirmed close release reservations; pending payment never does', async t => {
  const s = await setup(t)
  await s.importValues([value]); await s.enable()
  const order = (await (await s.create()).json()).order
  const item = s.db.prepare('SELECT id,version FROM inventory_items WHERE order_id=?').get(order.id)!
  assert.equal((await s.request('/api/admin/inventory/' + item.id, { action: 'release', version: item.version, note: 'too early' }, s.admin)).status, 409)
  await reconcileInventory(s.env)
  assert.equal(s.db.prepare('SELECT state FROM inventory_items WHERE order_id=?').get(order.id)!.state, 'reserved')
  s.db.prepare("UPDATE orders SET status='cancelled' WHERE id=?").run(order.id)
  await reconcileInventory(s.env)
  const released = s.db.prepare('SELECT state,order_id,version FROM inventory_items WHERE id=?').get(item.id)!
  assert.equal(released.state, 'available'); assert.equal(released.order_id, null)
  assert.equal(s.db.prepare('SELECT stock FROM catalog_plans WHERE id=?').get(plan)!.stock, 1)
  const again = (await (await s.create()).json()).order
  s.db.prepare("UPDATE orders SET status='cancelled' WHERE id=?").run(again.id)
  s.db.prepare("UPDATE payments SET state='closed' WHERE order_id=?").run(again.id)
  const reserved = s.db.prepare('SELECT id,version FROM inventory_items WHERE order_id=?').get(again.id)!
  assert.equal((await s.request('/api/admin/inventory/' + reserved.id, { action: 'release', version: reserved.version, note: 'payment closed' }, s.admin)).status, 200)
  assert.equal(s.db.prepare('SELECT state FROM inventory_items WHERE id=?').get(reserved.id)!.state, 'available')
})

test('admin quarantine is versioned and never recycles delivered items', async t => {
  const s = await setup(t)
  await s.importValues([value]); await s.enable()
  const list = await (await s.request('/api/admin/inventory', undefined, s.admin)).json()
  const item = list.items[0]
  assert.equal((await s.request('/api/admin/inventory/' + item.id, { action: 'quarantine', version: item.version - 1, note: 'stale' }, s.admin)).status, 409)
  assert.equal((await s.request('/api/admin/inventory/' + item.id, { action: 'quarantine', version: item.version, note: 'invalid fixture' }, s.admin)).status, 200)
  assert.equal(s.db.prepare('SELECT state FROM inventory_items WHERE id=?').get(item.id)!.state, 'quarantined')
  assert.equal(s.db.prepare('SELECT stock FROM catalog_plans WHERE id=?').get(plan)!.stock, 0)
  await s.importValues([value.replace('fixture-password', 'replacement-password')]); await s.enable()
  const order = (await (await s.create()).json()).order; await s.pay(order.id)
  const delivered = s.db.prepare('SELECT id,version FROM inventory_items WHERE order_id=?').get(order.id)!
  assert.equal((await s.request('/api/admin/inventory/' + delivered.id, { action: 'release', version: delivered.version, note: 'must not recycle' }, s.admin)).status, 409)
  assert.equal((await s.request('/api/admin/inventory/' + delivered.id, { action: 'quarantine', version: delivered.version, note: 'must not alter' }, s.admin)).status, 409)
})

test('encryption key rotation fails closed and recovery reuses the original item', async t => {
  const s = await setup(t)
  await s.importValues([value]); await s.enable()
  const order = (await (await s.create()).json()).order
  s.env.AUTH_SECRET = 'cd'.repeat(32); await s.pay(order.id)
  assert.equal(s.state.mails.length, 0); assert.equal(s.db.prepare('SELECT state FROM inventory_items WHERE order_id=?').get(order.id)!.state, 'reserved')
  s.env.AUTH_SECRET = 'ab'.repeat(32); await fulfillInventory(s.env, order.id)
  assert.equal(s.state.mails.length, 1); assert.equal((await s.view(order.id)).status, 'success')
})
