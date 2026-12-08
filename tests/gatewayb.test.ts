import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import worker from '../worker/index.ts'
import { customerFixture } from './customer-fixture.ts'
import { gatewayb, gatewaybConfig, gatewaybOrderID } from '../worker/payments/gatewayb.ts'
import { findPayment, refundThroughProvider } from '../worker/payments/service.ts'
import { getOrder } from '../worker/order-state.ts'
import type { Env } from '../worker/platform.ts'

const key = '0123456789abcdef0123456789abcdef'
const gatewayEnv = (): Env => ({ GATEWAYB_ENABLED: 'true', GATEWAYB_PID: '1001', GATEWAYB_KEY: key, GATEWAYB_API_BASE: 'https://gateway.example.test/root/', GATEWAYB_ALIPAY_CID: '12,13' } as Env)
function sign(fields: Record<string, string>) {
  const canonical = Object.keys(fields).filter(name => !['sign', 'sign_type'].includes(name) && fields[name] !== '').sort().map(name => `${name}=${fields[name]}`).join('&')
  return createHash('md5').update(canonical + key).digest('hex')
}

test('Gateway B validates configuration and maps order IDs without exposing secrets', async () => {
  assert.equal(gatewaybConfig(gatewayEnv(), 'alipay').base, 'https://gateway.example.test/root')
  assert.match(await gatewaybOrderID('YMX-TEST'), /^[a-f0-9]{32}$/)
  for (const patch of [{ GATEWAYB_ENABLED: 'false' }, { GATEWAYB_PID: '0' }, { GATEWAYB_KEY: 'short' }, { GATEWAYB_API_BASE: 'http://gateway.example.test' }, { GATEWAYB_API_BASE: 'https://user:pass@gateway.example.test' }]) {
    assert.throws(() => gatewaybConfig({ ...gatewayEnv(), ...patch } as Env, 'alipay'), /Invalid gateway configuration/)
  }
})

test('Gateway B create verifies the cashier trade and preserves the wire protocol', async t => {
  const env = gatewayEnv(), order = { id: 'YMX-GATEWAY-B', amountCents: 10140, subject: '会员 + 商品 & 发货', expiresAt: Date.now() + 60000, clientIp: '203.0.113.4' }
  const calls: { method: string; url: string; ua: string | null; fields: Record<string, string> }[] = []
  t.mock.method(globalThis, 'fetch', async (url: string | URL | Request, init: RequestInit = {}) => {
    const target = new URL(String(url)), headers = new Headers(init.headers)
    if ((init.method ?? 'GET') === 'GET') {
      assert.equal(target.searchParams.get('act'), 'order'); assert.equal(target.searchParams.get('pid'), '1001'); assert.equal(target.searchParams.get('key'), key)
      calls.push({ method: 'GET', url: target.toString(), ua: headers.get('User-Agent'), fields: {} })
      return Response.json({ code: 1, pid: 1001, type: 'alipay', money: '101.40', out_trade_no: await gatewaybOrderID(order.id), trade_no: null, status: 0 })
    }
    const fields: Record<string, string> = {}; for (const [name, value] of (init.body as FormData).entries()) fields[name] = String(value)
    calls.push({ method: 'POST', url: target.toString(), ua: headers.get('User-Agent'), fields })
    return Response.json({ code: 1, trade_no: 'GATEWAYB-TRADE', qrcode: 'https://cashier.example.test/qr' })
  })
  const provider = gatewayb(env, 'alipay')
  assert.deepEqual(await provider.create(order, 'https://shop.example.test/api/payments/notify/gatewayb-alipay'), { qr: 'https://cashier.example.test/qr' })
  assert.equal(calls.length, 2); assert.equal(calls[0].ua, 'anx-storefront/1.0'); assert.equal(calls[1].ua, 'anx-storefront/1.0')
  assert.equal(calls[0].fields.param, order.id); assert.equal(calls[0].fields.money, '101.40'); assert.equal(calls[0].fields.clientip, order.clientIp); assert.equal(calls[0].fields.cid, '12,13'); assert.equal(calls[0].fields.sign, sign(calls[0].fields))
  assert.equal((await provider.query(order)).status, 'pending')
})

test('Gateway B notifications reject tampering, duplicates and missing trade numbers', async t => {
  const provider = gatewayb(gatewayEnv(), 'alipay'), id = 'YMX-NOTIFY'
  const fields: Record<string, string> = { pid: '1001', type: 'alipay', money: '10.00', trade_no: 'TRADE-1', out_trade_no: await gatewaybOrderID(id), param: id, trade_status: 'TRADE_SUCCESS', sign_type: 'MD5' }
  const callback = (values: Record<string, string>, duplicate = false) => {
    const params = new URLSearchParams({ ...values, sign: sign(values) })
    if (duplicate) params.append('money', values.money)
    return new Request('https://shop.example.test/api/payments/notify/gatewayb-alipay?' + params)
  }
  assert.equal((await provider.notification(callback(fields))).status, 'paid')
  const tampered = new URLSearchParams({ ...fields, sign: sign(fields) }); tampered.set('money', '99.00')
  await assert.rejects(provider.notification(new Request('https://shop.example.test/notify?' + tampered)), /Invalid gateway notification/)
  await assert.rejects(provider.notification(callback(fields, true)), /Duplicate gateway notification/)
  await assert.rejects(provider.notification(callback({ ...fields, trade_no: '' })), /identity mismatch/)
  t.mock.method(globalThis, 'fetch', async () => new Response('{"code":1,"code":1}'))
  await assert.rejects(provider.query({ id, amountCents: 1000, subject: 'test', expiresAt: Date.now() + 60000 }), /unconfirmed/)
})

test('Gateway B refund verifies the original trade and never invents close or refund query', async t => {
  const provider = gatewayb(gatewayEnv(), 'alipay'), order = { id: 'YMX-REFUND', amountCents: 1000, subject: 'test', expiresAt: Date.now() + 60000, tradeNo: 'TRADE-1' }
  let refunds = 0
  t.mock.method(globalThis, 'fetch', async (url: string | URL | Request, init: RequestInit = {}) => {
    if ((init.method ?? 'GET') === 'GET') return Response.json({ code: 1, pid: '1001', type: 'alipay', money: '10.00', out_trade_no: await gatewaybOrderID(order.id), trade_no: 'TRADE-1', status: 1 })
    refunds++; return Response.json({ code: 1, msg: '退款成功' })
  })
  assert.deepEqual(await provider.refund(order, { id: 'case-1', amountCents: 500 }), { refunded: true, tradeNo: 'TRADE-1' })
  assert.equal(refunds, 1); assert.equal(await provider.close(order), false)
  await assert.rejects(provider.queryRefund(order, { id: 'case-1', amountCents: 500 }), /manual reconciliation/)
  await assert.rejects(provider.refund({ ...order, tradeNo: 'OTHER' }, { id: 'case-2', amountCents: 500 }), /original payment not verified/)
  assert.equal(refunds, 1)
})

test('Worker checkout uses Gateway B and ambiguous refunds are submitted only once', async t => {
  const s = await customerFixture(); t.after(() => s.db.close())
  Object.assign(s.env, { ORDER_TESTING_ENABLED: 'false', EMAIL_PRODUCTS_ENABLED: 'true', RESEND_API_KEY: 'mock-mail-key', RESEND_FROM: 'Anx <delivery@example.test>', PAYMENT_NOTIFY_ORIGIN: 'https://shop.example.invalid', PAYMENT_CHECKOUT_ENABLED: 'true', GATEWAYB_ENABLED: 'true', GATEWAYB_PID: '1001', GATEWAYB_KEY: key, GATEWAYB_API_BASE: 'https://gateway.example.test', GATEWAYB_ALIPAY_CID: '12,13', PAYMENT_PROVIDER: 'gatewayb-alipay' })
  const state = { orderId: '', paid: false, failRefund: false, refunds: 0 }
  t.mock.method(globalThis, 'fetch', async (url: string | URL | Request) => {
    const target = new URL(String(url))
    if (target.pathname === '/mapi.php') return Response.json({ code: 1, trade_no: 'TRADE-1', qrcode: 'https://cashier.example.test/qr' })
    if (target.pathname === '/api.php' && target.searchParams.get('act') === 'order') return Response.json({ code: 1, pid: '1001', type: 'alipay', money: '240.00', out_trade_no: await gatewaybOrderID(state.orderId), trade_no: state.paid ? 'TRADE-1' : null, status: state.paid ? 1 : 0 })
    if (target.pathname === '/api.php' && target.searchParams.get('act') === 'refund') { state.refunds++; if (state.failRefund) throw new Error('timeout after refund'); return Response.json({ code: 1 }) }
    throw new Error('Unexpected fetch')
  })
  const buyer = (await s.request('/api/orders/client', {})).headers.get('set-cookie')!.split(';')[0]
  const plan = s.db.prepare("SELECT price_cents FROM catalog_plans WHERE id='devin-max-1m'").get() as { price_cents: number }
  const created = await s.request('/api/orders', { key: crypto.randomUUID(), plan: 'devin-max-1m', expectedPrice: plan.price_cents, email: 'customer@example.test' }, buyer)
  assert.equal(created.status, 201, await created.clone().text())
  const order = (await created.json()).order
  state.orderId = order.id
  const options = await s.request(`/api/orders/${order.id}/payment`, { action: 'options' }, buyer)
  assert.deepEqual((await options.json()).methods, [{ method: 'alipay', name: '支付宝' }])
  const paymentRequest = new Request('https://shop.example.invalid/api/orders/' + order.id + '/payment', { method: 'POST', headers: { Origin: 'https://shop.example.invalid', 'Content-Type': 'application/json', Cookie: buyer, 'CF-Connecting-IP': '203.0.113.4' }, body: JSON.stringify({ action: 'create', method: 'alipay' }) })
  const paymentResponse = await worker.fetch(paymentRequest, s.env)
  assert.equal(paymentResponse.status, 200, await paymentResponse.clone().text())
  const payment = (await findPayment(s.env, order.id))!
  assert.equal(payment.provider, 'gatewayb-alipay'); assert.equal(payment.qr, 'https://cashier.example.test/qr')
  state.paid = true
  const notify: Record<string, string> = { pid: '1001', type: 'alipay', money: '240.00', trade_no: 'TRADE-1', out_trade_no: await gatewaybOrderID(order.id), param: order.id, trade_status: 'TRADE_SUCCESS', sign_type: 'MD5' }
  const wrongAmount: Record<string, string> = { ...notify, money: '1.00' }
  const rejected = await s.request('/api/payments/notify/gatewayb-alipay?' + new URLSearchParams({ ...wrongAmount, sign: sign(wrongAmount) }))
  assert.equal(await rejected.text(), 'failure'); assert.equal((await getOrder(s.env, order.id)).payment_status, 'unpaid')
  const callback = await s.request('/api/payments/notify/gatewayb-alipay?' + new URLSearchParams({ ...notify, sign: sign(notify) }))
  assert.equal(await callback.text(), 'success'); assert.equal((await getOrder(s.env, order.id)).payment_status, 'paid')
  s.db.prepare('UPDATE orders SET refund_hold=1 WHERE id=?').run(order.id)
  state.failRefund = true
  await assert.rejects(refundThroughProvider(s.env, await getOrder(s.env, order.id), '11111111-1111-4111-8111-111111111111', plan.price_cents), /退款已提交/)
  assert.equal(state.refunds, 1); assert.equal(s.db.prepare("SELECT state FROM payment_refund_attempts WHERE id='11111111-1111-4111-8111-111111111111'").get()!.state, 'submitted')
  await assert.rejects(refundThroughProvider(s.env, await getOrder(s.env, order.id), '11111111-1111-4111-8111-111111111111', plan.price_cents), /不能重复发起/)
  assert.equal(state.refunds, 1)
  const now = Date.now()
  s.db.prepare("INSERT INTO refund_cases(id,order_id,request_key,reason,status,requested_cents,approved_cents,version,created_at,updated_at,last_event_id) VALUES('11111111-1111-4111-8111-111111111111',?,?,'测试退款','approved',?,?,0,?,?,?)").run(order.id, crypto.randomUUID(), plan.price_cents, plan.price_cents, now, now, crypto.randomUUID())
  const confirmed = await s.request('/api/admin/refunds/11111111-1111-4111-8111-111111111111', { action: 'confirm-payment-refund', version: 0, amountCents: plan.price_cents, note: '已在商户后台核实退款', reference: 'REFUND-1' }, s.admin)
  assert.equal(confirmed.status, 200, await confirmed.clone().text())
  assert.equal(state.refunds, 1); assert.equal(s.db.prepare("SELECT state FROM payment_refund_attempts WHERE id='11111111-1111-4111-8111-111111111111'").get()!.state, 'confirmed')
  assert.equal((await getOrder(s.env, order.id)).refunded_cents, plan.price_cents)
})
